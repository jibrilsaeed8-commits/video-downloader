/**
 * queue.js — the download queue. Owns every download the popup starts:
 * direct files (chrome.downloads) and HLS streams (offscreen fetch + mux,
 * then chrome.downloads on the resulting blob).
 *
 * Jobs persist in chrome.storage.session (`job:<id>`) so a service-worker
 * restart mid-download loses nothing; `rehydrate()` picks them back up.
 * History persists in chrome.storage.local (`history`, newest first).
 *
 * All chrome APIs come in through `deps`, so the queue is unit-testable.
 *
 * History, live recordings, offscreen-only hosts and restart recovery live
 * in queue-*.js; each gets the shared context `ctx` built in createQueue.
 */

import { joinDownloadPath } from './filename-core.js';
import { DEFAULT_SETTINGS, MAX_CONCURRENT_MIN, MAX_CONCURRENT_MAX } from './settings.js';
import { BUSY, usesOffscreen, usesFfmpeg, kindOf } from './job-kinds.js';
import { createHistory } from './queue-history.js';
import { createOffscreenHosts } from './queue-offscreen-hosts.js';
import { createLive, LOST_RECORDING } from './queue-live.js';
import { createResume } from './queue-resume.js';
import { createSaves, saveAsDismissed } from './queue-save.js';

const JOB_PREFIX = 'job:';
/** States in which a browser download (downloadId) is in flight. */
const HAS_DOWNLOAD = new Set(['running', 'saving']);
/**
 * Browser-download errors that mean the server refused the request. Many
 * CDNs refuse requests without the site's Referer, which chrome.downloads
 * can't send (and declarativeNetRequest rules don't reach); such a direct
 * download is retried once by fetching it in the offscreen document.
 */
const SERVER_REFUSED = new Set(['SERVER_FAILED', 'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT']);

/** Live recordings start at once and never take a download slot. */
const takesSlot = (job) => job.kind !== 'live' && BUSY.has(job.state);

/**
 * @param {object} deps
 * @param {{get, set, remove}} deps.storage   chrome.storage.session-like
 * @param {{get, set, remove}} deps.local     chrome.storage.local-like
 * @param {{download, search, cancel}} deps.downloads  promise-returning
 * @param {(title: string, msg: string, jobId: string, downloadId: number|null) => void} deps.notify
 * @param {{start(job), fetchFile(job), cancel(jobId), revoke(blobUrl)}} deps.offscreen
 * @param {() => Promise<object>} deps.getSettings
 * @param {(job: object) => void} [deps.onChange]
 */
export function createQueue(deps) {
  const onChange = deps.onChange || (() => {});

  // Every public operation runs one at a time: state transitions read and
  // write storage, and interleaving two of them would double-start jobs.
  let chain = Promise.resolve();
  const serial = (fn) => (...args) => {
    const run = chain.then(() => fn(...args));
    chain = run.catch(() => {});
    return run;
  };

  // ---------------------------------------------------------------- storage

  async function allJobs() {
    const all = await deps.storage.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith(JOB_PREFIX))
      .map(([, v]) => v)
      .sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
  }

  async function save(job) {
    await deps.storage.set({ [JOB_PREFIX + job.id]: job });
    onChange(job);
  }

  async function getJob(id) {
    const got = await deps.storage.get(JOB_PREFIX + id);
    return got[JOB_PREFIX + id] || null;
  }

  // The pieces in other modules share this closure's storage helpers, finish()
  // and pump() through ctx, so there is still one queue state. Their public
  // methods are wrapped in this closure's serial() below, like the rest; inside
  // a piece they call each other unwrapped, as before. The functions put in ctx
  // must stay hoisted function declarations: a const arrow declared below this
  // line would throw when createQueue runs.
  const ctx = { deps, save, getJob, allJobs, finish, pump };
  const { writeHistory, getHistory, clearHistory } = createHistory(ctx);
  const { offscreenHost, rememberOffscreenHost } = createOffscreenHosts(ctx);
  const saves = createSaves(ctx);
  const {
    startRecording, stop, handleRecProgress, handleRecPart, partEnded, settleRecording, findPart,
  } = createLive(ctx, saves);
  const { reconcileHls, rehydrate } = createResume(ctx, { partEnded, pollDirect, startSave: saves.startSave });

  // ---------------------------------------------------------------- lifecycle

  let seq = 0;

  async function startJob(job) {
    if (job.kind === 'live') return startRecording(job);
    job.state = 'running';
    job.startedAt = Date.now();
    job.progress = { done: 0, total: 0, bytes: 0 };
    try {
      await save(job);
      if (job.kind === 'direct' && await offscreenHost(job.option.url)) {
        job.viaOffscreen = true;
        await save(job);
        await deps.offscreen.fetchFile(job);
      } else if (job.kind === 'direct') {
        job.downloadId = await deps.downloads.download({
          url: job.option.url, filename: job.filename, saveAs: Boolean(job.saveAs),
        });
        await save(job);
      } else if (job.kind === 'convert') {
        await deps.offscreen.fetchFile(job);
      } else {
        await deps.offscreen.start(job);
      }
    } catch (err) {
      if (saveAsDismissed(job.saveAs, err)) return finish(job, 'cancelled');
      await finish(job, 'failed', (err && err.message) || String(err));
    }
  }

  /** The next queued job that fits a free slot (one ffmpeg job at a time), from fresh storage. */
  async function pickNext() {
    const settings = await deps.getSettings();
    const max = Math.max(MAX_CONCURRENT_MIN, Math.min(MAX_CONCURRENT_MAX, settings.maxConcurrent || DEFAULT_SETTINGS.maxConcurrent));
    const jobs = await allJobs();
    if (jobs.filter(takesSlot).length >= max) return null;
    const ffmpegBusy = jobs.some((j) => usesFfmpeg(j) && BUSY.has(j.state));
    return jobs.find((j) => j.state === 'queued' && !(usesFfmpeg(j) && ffmpegBusy)) || null;
  }

  // A failed start calls finish() → pump() from inside pump(). The inner call
  // only flags another pass; the outer loop re-reads storage before each start,
  // so no job is ever started from a stale copy.
  let pumping = false;
  let pumpAgain = false;

  /** Start queued jobs while slots are free. */
  async function pump() {
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    try {
      do {
        pumpAgain = false;
        for (let next = await pickNext(); next; next = await pickNext()) await startJob(next);
      } while (pumpAgain);
    } finally {
      pumping = false;
    }
  }

  /** Terminal transition: drop from the active set, record, notify, refill. */
  async function finish(job, state, error = null) {
    const live = job.kind === 'live';
    let savedName = job.filename;
    if (live) {
      // Leftover blobs of parts that never reached a browser download.
      for (const p of job.parts || []) if (p.state === 'saving' && p.blobUrl) deps.offscreen.revoke(p.blobUrl);
      const saved = (job.parts || []).filter((p) => p.state === 'saved');
      job.sizeBytes = saved.reduce((n, p) => n + (p.sizeBytes || 0), 0) || null;
      job.downloadId = saved.length ? saved[saved.length - 1].downloadId : null;
      if (saved.length) savedName = saved[saved.length - 1].filename || job.filename;
    }
    job.state = state;
    job.error = error;
    await deps.storage.remove(JOB_PREFIX + job.id);
    if (state === 'done' && job.kind === 'direct' && job.viaOffscreen) {
      await rememberOffscreenHost(job.option.url).catch(() => {});
    }
    onChange(job);

    const settings = await deps.getSettings();
    if ((state === 'done' || state === 'failed') && settings.keepHistory !== false) {
      // A history that can't be written (storage full) must not stop the
      // notification or the next queued job.
      await writeHistory(job, state, savedName, error, live).catch(() => {});
    }
    if (state === 'done' && settings.notify && live) {
      const n = job.parts.length;
      deps.notify(n > 1 ? 'Recording saved (' + n + ' parts)' : 'Recording saved',
        'Saved: ' + (job.meta && job.meta.name || job.filename), job.id, job.downloadId ?? null);
    } else if (state === 'done' && settings.notify) {
      deps.notify('Download finished', 'Downloaded: ' + (job.meta && job.meta.name || job.filename), job.id, job.downloadId ?? null);
    }
    await pump();
  }

  async function findByDownloadId(downloadId) {
    return (await allJobs()).find((j) => j.downloadId === downloadId && HAS_DOWNLOAD.has(j.state)) || null;
  }

  /** Retry a refused direct download by fetching it in the offscreen document. */
  async function fetchViaOffscreen(job) {
    job.viaOffscreen = true;
    job.downloadId = null;
    job.state = 'running';
    job.startedAt = Date.now();
    job.progress = { done: 0, total: 0, bytes: 0 };
    try {
      await save(job);
      await deps.offscreen.fetchFile(job);
    } catch (err) {
      await finish(job, 'failed', (err && err.message) || String(err));
    }
  }

  async function downloadEnded(job, ok, errorCode) {
    if (!ok && await saves.saveAgain(job, job, Boolean(job.saveAs), errorCode)) return;
    if (job.blobUrl) deps.offscreen.revoke(job.blobUrl);
    if (ok) return finish(job, 'done');
    if (job.kind === 'direct' && !job.viaOffscreen && SERVER_REFUSED.has(errorCode)) {
      return fetchViaOffscreen(job);
    }
    // Save As dismissed in Chromium; Firefox's way is in queue-save.js.
    if (errorCode === 'USER_CANCELED') return finish(job, 'cancelled');
    return finish(job, 'failed', errorCode || 'Download interrupted');
  }

  // ---------------------------------------------------------------- public

  async function enqueue(req) {
    const job = {
      id: crypto.randomUUID(),
      seq: seq++,
      createdAt: Date.now(),
      kind: kindOf(req.option),
      sourceId: req.sourceId,
      tabId: req.tabId,
      option: req.option,
      mode: req.mode === 'audio' ? 'audio' : 'av',
      filename: req.filename,
      saveAs: Boolean(req.saveAs),
      meta: req.meta || {},
      request: structuredClone(req),
      state: 'queued',
      progress: { done: 0, total: 0, bytes: 0 },
      downloadId: null,
      blobUrl: null,
      sizeBytes: null,
      error: null,
    };
    await save(job);
    if (job.kind === 'live') await startRecording(job);
    else await pump();
    return (await getJob(job.id)) || job;
  }

  async function cancel(jobId) {
    const job = await getJob(jobId);
    if (!job) return;
    if (usesOffscreen(job) && BUSY.has(job.state)) {
      await deps.offscreen.cancel(job.id);
    }
    if (job.downloadId != null && HAS_DOWNLOAD.has(job.state)) {
      try { await deps.downloads.cancel(job.downloadId); } catch { /* already gone */ }
    }
    if (job.blobUrl) deps.offscreen.revoke(job.blobUrl);
    await finish(job, 'cancelled');
  }

  async function handleDownloadChanged(delta) {
    if (!delta || !delta.state) return;
    const st = delta.state.current;
    if (st !== 'complete' && st !== 'interrupted') return;
    const hit = await findPart(delta.id);
    if (hit) return partEnded(hit.job, hit.part, st === 'complete', delta.error && delta.error.current);
    const job = await findByDownloadId(delta.id);
    if (!job) return;
    if (st === 'complete') {
      if (job.kind === 'direct') {
        const [item] = await deps.downloads.search({ id: delta.id });
        if (item) job.sizeBytes = item.fileSize || item.totalBytes || item.bytesReceived || null;
      }
      return downloadEnded(job, true);
    }
    return downloadEnded(job, false, delta.error && delta.error.current);
  }

  async function handleHlsProgress(msg) {
    const job = await getJob(msg.requestId);
    if (!job || !BUSY.has(job.state)) return;
    if (msg.phase === 'muxing') {
      job.state = 'muxing';
      if (typeof msg.ratio === 'number') job.progress = { ...job.progress, ratio: msg.ratio };
    }
    else job.progress = { done: msg.done || 0, total: msg.total || 0, bytes: msg.bytes || 0 };
    await save(job);
  }

  async function handleHlsFinished(msg) {
    const job = await getJob(msg.requestId);
    if (!job || !BUSY.has(job.state)) {
      // Cancelled (or unknown): nobody will save this blob.
      if (msg.blobUrl) deps.offscreen.revoke(msg.blobUrl);
      return;
    }
    if (job.kind === 'live') {
      if (!msg.ok && msg.cancelled) return finish(job, 'cancelled');
      job.state = 'saving';
      job.endError = msg.ok ? null : (msg.error || LOST_RECORDING);
      await save(job);
      return settleRecording(job);
    }
    if (!msg.ok) {
      return finish(job, msg.cancelled ? 'cancelled' : 'failed', msg.error || 'Download failed');
    }
    job.state = 'saving';
    job.blobUrl = msg.blobUrl;
    job.sizeBytes = msg.sizeBytes || null;
    await save(job);
    try {
      await saves.startSave(job, job, Boolean(job.saveAs));
    } catch (err) {
      deps.offscreen.revoke(msg.blobUrl);
      if (saveAsDismissed(job.saveAs, err)) return finish(job, 'cancelled');
      return finish(job, 'failed', (err && err.message) || String(err));
    }
    await pump(); // the HLS slot is free while saving
  }

  /** Refresh progress of in-flight browser downloads; catch missed events. */
  async function pollDirect() {
    for (const job of await allJobs()) {
      if (job.kind === 'live') {
        for (const part of (job.parts || []).filter((p) => p.state === 'saving' && p.downloadId != null)) {
          const [item] = await deps.downloads.search({ id: part.downloadId });
          if (item && (item.state === 'complete' || item.state === 'interrupted')) {
            await partEnded(job, part, item.state === 'complete', item.error);
          }
        }
        continue;
      }
      if (job.downloadId == null || !HAS_DOWNLOAD.has(job.state)) continue;
      const [item] = await deps.downloads.search({ id: job.downloadId });
      if (!item) continue;
      if (item.state === 'complete') {
        if (job.kind === 'direct') job.sizeBytes = item.fileSize || item.totalBytes || item.bytesReceived || null;
        await downloadEnded(job, true);
      } else if (item.state === 'interrupted') {
        await downloadEnded(job, false, item.error);
      } else if (job.kind === 'direct') {
        job.progress = { done: 0, total: item.totalBytes > 0 ? item.totalBytes : 0, bytes: item.bytesReceived || 0 };
        await save(job);
      }
    }
  }

  async function listActive() {
    return allJobs();
  }

  async function hasPollable() {
    return (await allJobs()).some((j) => (j.downloadId != null && HAS_DOWNLOAD.has(j.state))
      || (j.kind === 'live' && (j.parts || []).some((p) => p.state === 'saving' && p.downloadId != null)));
  }

  async function retry(historyId) {
    const entry = (await getHistory()).find((h) => h.id === historyId);
    if (!entry || !entry.request || entry.live) throw new Error('nothing to retry');
    // History can hold a name an older version made that browsers refuse.
    const { filename } = entry.request;
    const cut = filename.lastIndexOf('/');
    return enqueue({ ...entry.request, filename: joinDownloadPath(filename.slice(0, Math.max(cut, 0)), filename.slice(cut + 1)) });
  }

  return {
    enqueue: serial(enqueue),
    cancel: serial(cancel),
    handleDownloadChanged: serial(handleDownloadChanged),
    handleHlsProgress: serial(handleHlsProgress),
    handleHlsFinished: serial(handleHlsFinished),
    stop: serial(stop),
    handleRecProgress: serial(handleRecProgress),
    handleRecPart: serial(handleRecPart),
    pollDirect: serial(pollDirect),
    rehydrate: serial(rehydrate),
    retry: serial(retry),
    listActive: serial(listActive),
    pump: serial(pump),
    reconcileHls: serial(reconcileHls),
    /** Run fn(activeJobs) with no queue operation in between (e.g. closing offscreen). */
    exclusive: serial(async (fn) => fn(await allJobs())),
    hasPollable: serial(hasPollable),
    getHistory,
    clearHistory,
  };
}
