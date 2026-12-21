/**
 * downloads.js — the download queue. Owns every download the popup starts:
 * direct files (chrome.downloads) and HLS streams (offscreen fetch + mux,
 * then chrome.downloads on the resulting blob).
 *
 * Jobs persist in chrome.storage.session (`job:<id>`) so a service-worker
 * restart mid-download loses nothing; `rehydrate()` picks them back up.
 * History persists in chrome.storage.local (`history`, newest first).
 *
 * All chrome APIs come in through `deps`, so the queue is unit-testable.
 */

import { DEFAULT_SETTINGS, MAX_CONCURRENT_MIN, MAX_CONCURRENT_MAX } from './settings.js';

export const HISTORY_CAP = 200;
const JOB_PREFIX = 'job:';
/** States in which the offscreen document or the browser is working on a job. */
const BUSY = new Set(['running', 'muxing', 'recording']);
/** States in which a browser download (downloadId) is in flight. */
const HAS_DOWNLOAD = new Set(['running', 'saving']);
/**
 * Browser-download errors that mean the server refused the request. Many
 * CDNs refuse requests without the site's Referer, which chrome.downloads
 * can't send (and declarativeNetRequest rules don't reach); such a direct
 * download is retried once by fetching it in the offscreen document.
 */
const SERVER_REFUSED = new Set(['SERVER_FAILED', 'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT']);

/** Jobs the offscreen document is fetching: HLS streams, MP3 conversions and refused direct files. */
export function usesOffscreen(job) {
  return usesFfmpeg(job) || job.kind === 'live' || Boolean(job.viaOffscreen);
}

/** Live recordings start at once and never take a download slot. */
const takesSlot = (job) => job.kind !== 'live' && BUSY.has(job.state);

/** `T.mp4` for a one-part recording, else `T (part N).mp4`. */
export function partFilename(filename, n, only) {
  if (only) return filename;
  const m = /^(.*?)(\.[^./\\]+)?$/.exec(filename);
  return m[1] + ' (part ' + n + ')' + (m[2] || '');
}

/**
 * Hosts whose files only downloaded through the offscreen fetch (session
 * storage). A browser download can't send the site's Referer (session rules
 * don't reach chrome.downloads), so their next file skips that doomed try.
 */
const OFFSCREEN_HOSTS_KEY = 'offscreenHosts';
const OFFSCREEN_HOSTS_CAP = 50;

function hostOf(url) {
  try { return new URL(url).host; } catch { return null; }
}

const LOST_RECORDING = 'Recording stopped unexpectedly — parts already saved are kept';

/** Jobs that need ffmpeg, which runs one job at a time. */
function usesFfmpeg(job) {
  return job.kind === 'hls' || job.kind === 'convert' || job.kind === 'dash';
}

/** A busy offscreen job missing from the offscreen document this long after its start is lost. */
export const HLS_LOST_GRACE_MS = 15_000;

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

  // ---------------------------------------------------------------- lifecycle

  let seq = 0;

  /**
   * 'dash' / 'hls': offscreen stream download (MP3 rows of a stream too);
   * 'convert': offscreen file fetch + MP3; else chrome.downloads.
   */
  function kindOf(option) {
    if (option && option.live) return 'live';
    if (option && option.dashUrl) return 'dash';
    if (option && option.hlsVariantUrl) return 'hls';
    return option && option.mp3Kbps ? 'convert' : 'direct';
  }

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
      await finish(job, 'failed', (err && err.message) || String(err));
    }
  }

  async function startRecording(job) {
    job.state = 'recording';
    job.startedAt = Date.now();
    job.progress = { seconds: 0, bytes: 0, part: 0 };
    job.parts = [];
    try {
      await save(job);
      await deps.offscreen.record(job);
    } catch (err) {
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

  /** Add a finished job to the history list (newest first). */
  async function writeHistory(job, state, savedName, error, live) {
    const got = await deps.local.get('history');
    const history = Array.isArray(got.history) ? got.history : [];
    history.unshift({
      id: job.id,
      name: job.meta && job.meta.name || job.filename,
      filename: savedName,
      thumbnail: job.meta && job.meta.thumbnail || null,
      site: job.meta && job.meta.site || null,
      sizeBytes: job.sizeBytes || (job.progress && job.progress.bytes) || null,
      finishedAt: Date.now(),
      ok: state === 'done',
      error,
      downloadId: job.downloadId ?? null,
      request: job.request,
      live,
    });
    await deps.local.set({ history: history.slice(0, HISTORY_CAP) });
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

  async function offscreenHosts() {
    const got = await deps.storage.get(OFFSCREEN_HOSTS_KEY);
    return Array.isArray(got[OFFSCREEN_HOSTS_KEY]) ? got[OFFSCREEN_HOSTS_KEY] : [];
  }

  async function offscreenHost(url) {
    const host = hostOf(url);
    return Boolean(host) && (await offscreenHosts()).includes(host);
  }

  async function rememberOffscreenHost(url) {
    const host = hostOf(url);
    if (!host) return;
    const hosts = (await offscreenHosts()).filter((h) => h !== host);
    hosts.push(host);
    await deps.storage.set({ [OFFSCREEN_HOSTS_KEY]: hosts.slice(-OFFSCREEN_HOSTS_CAP) });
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
    if (job.blobUrl) deps.offscreen.revoke(job.blobUrl);
    if (ok) return finish(job, 'done');
    if (job.kind === 'direct' && !job.viaOffscreen && SERVER_REFUSED.has(errorCode)) {
      return fetchViaOffscreen(job);
    }
    // Dismissing the Save As dialog is the user cancelling, not a failure.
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

  // ---------------------------------------------------------------- live
  async function stop(jobId) {
    const job = await getJob(jobId);
    if (!job || job.kind !== 'live' || job.state !== 'recording') return;
    job.stopping = true;
    await save(job);
    await deps.offscreen.stop(job.id);
  }

  async function handleRecProgress(msg) {
    const job = await getJob(msg.requestId);
    if (!job || job.kind !== 'live' || job.state !== 'recording') return;
    job.progress = { seconds: msg.seconds || 0, bytes: msg.bytes || 0, part: msg.part || 0, at: Date.now() };
    await save(job);
  }

  async function handleRecPart(msg) {
    const job = await getJob(msg.requestId);
    if (!job || job.kind !== 'live' || !['recording', 'saving'].includes(job.state)) {
      if (msg.blobUrl) deps.offscreen.revoke(msg.blobUrl);
      return;
    }
    const filename = partFilename(job.filename, msg.part, msg.part === 1 && msg.last === true);
    const part = { n: msg.part, filename, downloadId: null, sizeBytes: msg.sizeBytes || null, state: 'saving', blobUrl: msg.blobUrl };
    job.parts.push(part);
    await save(job);
    try {
      // Never Save As: a dialog every 30 minutes while the user is away helps no one.
      part.downloadId = await deps.downloads.download({ url: msg.blobUrl, filename, saveAs: false });
      await save(job);
    } catch {
      await partEnded(job, part, false);
    }
  }

  /** A part's browser download ended (or never started). */
  async function partEnded(job, part, ok) {
    if (part.blobUrl) deps.offscreen.revoke(part.blobUrl);
    part.state = ok ? 'saved' : 'failed';
    delete part.blobUrl;
    await save(job);
    await settleRecording(job);
  }

  /** A recording whose recorder ended is done once every part's download has. */
  async function settleRecording(job) {
    if (job.state !== 'saving' || job.parts.some((p) => p.state === 'saving')) return;
    const saved = job.parts.filter((p) => p.state === 'saved').length;
    if (!job.parts.length) return finish(job, 'failed', job.endError || 'Nothing was recorded');
    if (job.endError) return finish(job, 'failed', job.endError);
    if (saved < job.parts.length) return finish(job, 'failed', saved + ' of ' + job.parts.length + ' parts saved');
    return finish(job, 'done');
  }

  /** The live job and part a browser download belongs to. */
  async function findPart(downloadId) {
    for (const job of await allJobs()) {
      if (job.kind !== 'live') continue;
      const part = (job.parts || []).find((p) => p.downloadId === downloadId && p.state === 'saving');
      if (part) return { job, part };
    }
    return null;
  }

  async function handleDownloadChanged(delta) {
    if (!delta || !delta.state) return;
    const st = delta.state.current;
    if (st !== 'complete' && st !== 'interrupted') return;
    const hit = await findPart(delta.id);
    if (hit) return partEnded(hit.job, hit.part, st === 'complete');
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
      job.downloadId = await deps.downloads.download({
        url: msg.blobUrl, filename: job.filename, saveAs: Boolean(job.saveAs),
      });
      await save(job);
    } catch (err) {
      deps.offscreen.revoke(msg.blobUrl);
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
            await partEnded(job, part, item.state === 'complete');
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

  /**
   * Fail busy offscreen jobs the offscreen document isn't running any more (it
   * crashed or was closed), so they don't hold the HLS slot forever.
   * @param {string[]} activeIds  job ids the offscreen document reports
   */
  async function reconcileHls(activeIds, now = Date.now()) {
    const active = new Set(activeIds);
    for (const job of await allJobs()) {
      if (!usesOffscreen(job) || !BUSY.has(job.state) || active.has(job.id)) continue;
      if (now - (job.startedAt || 0) < HLS_LOST_GRACE_MS) continue;
      await finish(job, 'failed', job.kind === 'live' ? LOST_RECORDING : 'Stream download stopped unexpectedly — try again');
    }
  }

  /**
   * A save whose browser download never got its id: the service worker died
   * between starting the save and hearing back. Adopt the download if the
   * browser did start it, else start it again; a blob that's gone fails it.
   * Without this the job (or recording part) shows "Saving…" forever.
   */
  async function resumeSave(url, filename, saveAs) {
    const [found] = await deps.downloads.search({ url }).catch(() => []);
    if (found) return found.id;
    return deps.downloads.download({ url, filename, saveAs });
  }

  async function resumeSaves() {
    for (const job of await allJobs()) {
      if (job.kind === 'live') {
        for (const part of (job.parts || []).filter((p) => p.state === 'saving' && p.downloadId == null && p.blobUrl)) {
          try {
            part.downloadId = await resumeSave(part.blobUrl, part.filename, false);
            await save(job);
          } catch {
            await partEnded(job, part, false);
          }
        }
      } else if (job.state === 'saving' && job.downloadId == null && job.blobUrl) {
        try {
          job.downloadId = await resumeSave(job.blobUrl, job.filename, Boolean(job.saveAs));
          await save(job);
        } catch (err) {
          deps.offscreen.revoke(job.blobUrl);
          await finish(job, 'failed', (err && err.message) || 'Saving failed — try again');
        }
      }
    }
  }

  async function rehydrate() {
    await resumeSaves();
    await pollDirect();
    await pump();
  }

  async function getHistory() {
    const got = await deps.local.get('history');
    return Array.isArray(got.history) ? got.history : [];
  }

  async function clearHistory() {
    await deps.local.remove('history');
  }

  async function retry(historyId) {
    const entry = (await getHistory()).find((h) => h.id === historyId);
    if (!entry || !entry.request || entry.live) throw new Error('nothing to retry');
    return enqueue(entry.request);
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
