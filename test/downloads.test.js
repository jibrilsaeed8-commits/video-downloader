import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue, HISTORY_CAP, partFilename, HLS_LOST_GRACE_MS } from '../background/downloads.js';
import { sleep } from './helpers/async.js';

function memStore() {
  const data = {};
  return {
    data,
    async get(keys) {
      if (keys == null) return structuredClone(data); // chrome.storage returns copies
      const ks = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of ks) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) data[k] = structuredClone(v); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
  };
}

function setup(settings = {}) {
  const calls = { download: [], cancelDl: [], offStart: [], offCancel: [], revoke: [], notify: [], changes: [] };
  let nextDl = 100;
  const searchState = {};
  const deps = {
    storage: memStore(),
    local: memStore(),
    downloads: {
      async download(opts) { calls.download.push(opts); return nextDl++; },
      async search({ id }) { return searchState[id] ? [searchState[id]] : []; },
      async cancel(id) { calls.cancelDl.push(id); },
    },
    notify: (title, msg, jobId) => calls.notify.push({ title, msg, jobId }),
    offscreen: {
      async start(job) { calls.offStart.push(job.id); },
      async cancel(jobId) { calls.offCancel.push(jobId); },
      async fetchFile(job) { (calls.offFetch ||= []).push(job.id); },
      async record(job) { (calls.offRecord ||= []).push(job.id); },
      async stop(jobId) { (calls.offStop ||= []).push(jobId); },
      revoke: (u) => calls.revoke.push(u),
    },
    getSettings: async () => ({ maxConcurrent: 3, notify: true, keepHistory: true, ...settings }),
    onChange: (job) => calls.changes.push({ id: job.id, state: job.state }),
  };
  return { q: createQueue(deps), deps, calls, searchState };
}

const direct = (n) => ({
  sourceId: 's' + n, tabId: 1, mode: 'av', filename: 'f' + n + '.mp4', saveAs: false,
  option: { id: 'o' + n, url: 'https://x.test/' + n + '.mp4' },
  meta: { name: 'Video ' + n, thumbnail: null, site: 'x.test' },
});
const hls = (n) => ({
  sourceId: 'h' + n, tabId: 1, mode: 'av', filename: 'h' + n + '.mp4', saveAs: false,
  option: { id: 'oh' + n, hlsVariantUrl: 'https://x.test/' + n + '.m3u8', hlsAudioUrl: null },
  meta: { name: 'Stream ' + n, thumbnail: null, site: 'x.test' },
});

const states = async (q) => Object.fromEntries((await q.listActive()).map((j) => [j.sourceId, j.state]));

test('respects maxConcurrent and starts the next when a slot frees', async () => {
  const { q, calls } = setup({ maxConcurrent: 2 });
  await q.enqueue(direct(1)); await q.enqueue(direct(2)); await q.enqueue(direct(3));
  assert.deepEqual(await states(q), { s1: 'running', s2: 'running', s3: 'queued' });
  assert.equal(calls.download.length, 2);
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.deepEqual(await states(q), { s2: 'running', s3: 'running' });
  assert.equal(calls.download.length, 3);
});

test('one hls at a time, even with free slots', async () => {
  const { q, calls } = setup({ maxConcurrent: 3 });
  await q.enqueue(hls(1)); await q.enqueue(hls(2)); await q.enqueue(direct(3));
  assert.deepEqual(await states(q), { h1: 'running', h2: 'queued', s3: 'running' });
  assert.equal(calls.offStart.length, 1);
});

test('direct job lifecycle: done, history, one notification', async () => {
  const { q, calls, searchState } = setup();
  const job = await q.enqueue(direct(1));
  assert.deepEqual(calls.download[0], { url: 'https://x.test/1.mp4', filename: 'f1.mp4', saveAs: false });
  searchState[100] = { id: 100, bytesReceived: 50, totalBytes: 100, state: 'in_progress' };
  await q.pollDirect();
  assert.equal((await q.listActive())[0].progress.bytes, 50);
  searchState[100] = { id: 100, bytesReceived: 100, totalBytes: 100, fileSize: 100, state: 'complete' };
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.equal((await q.listActive()).length, 0);
  const h = await q.getHistory();
  assert.equal(h.length, 1);
  assert.equal(h[0].ok, true);
  assert.equal(h[0].name, 'Video 1');
  assert.equal(h[0].downloadId, 100);
  assert.deepEqual(h[0].request.option, direct(1).option);
  assert.equal(calls.notify.length, 1);
  assert.equal(calls.notify[0].jobId, job.id);
  assert.match(calls.notify[0].msg, /Video 1/);
});

test('no notification when settings.notify is false', async () => {
  const { q, calls } = setup({ notify: false });
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.equal(calls.notify.length, 0);
});

test('hls lifecycle: progress, muxing, saving, revoke, done', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(hls(1));
  await q.handleHlsProgress({ requestId: job.id, done: 3, total: 10, bytes: 999 });
  let [j] = await q.listActive();
  assert.deepEqual(j.progress, { done: 3, total: 10, bytes: 999 });
  await q.handleHlsProgress({ requestId: job.id, phase: 'muxing' });
  [j] = await q.listActive();
  assert.equal(j.state, 'muxing');
  await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 5000 });
  [j] = await q.listActive();
  assert.equal(j.state, 'saving');
  assert.deepEqual(calls.download.at(-1), { url: 'blob:x/1', filename: 'h1.mp4', saveAs: false });
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.deepEqual(calls.revoke, ['blob:x/1']);
  assert.equal((await q.listActive()).length, 0);
  assert.equal((await q.getHistory())[0].sizeBytes, 5000);
});

test('next hls starts once the first is saving', async () => {
  const { q, calls } = setup();
  const a = await q.enqueue(hls(1)); await q.enqueue(hls(2));
  await q.handleHlsFinished({ requestId: a.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 1 });
  assert.deepEqual(await states(q), { h1: 'saving', h2: 'running' });
  assert.equal(calls.offStart.length, 2);
});

test('hls failure → failed history entry', async () => {
  const { q } = setup();
  const a = await q.enqueue(hls(1));
  await q.handleHlsFinished({ requestId: a.id, ok: false, error: 'Segment 3 fetch failed: 403' });
  const h = await q.getHistory();
  assert.equal(h[0].ok, false);
  assert.match(h[0].error, /403/);
});

test('cancel: queued never starts; running hls calls offscreen.cancel; late finish revoked', async () => {
  const { q, calls } = setup({ maxConcurrent: 1 });
  const a = await q.enqueue(hls(1));
  const b = await q.enqueue(direct(2));
  await q.cancel(b.id);
  assert.deepEqual(await states(q), { h1: 'running' });
  await q.cancel(a.id);
  assert.deepEqual(calls.offCancel, [a.id]);
  assert.equal((await q.listActive()).length, 0);
  await q.handleHlsFinished({ requestId: a.id, ok: true, blobUrl: 'blob:late', sizeBytes: 1 });
  assert.deepEqual(calls.revoke, ['blob:late']);
  assert.equal(calls.download.length, 0, 'cancelled queued direct job must never start');
  assert.equal((await q.getHistory()).length, 0, 'cancelled jobs are not history');
});

test('cancel running direct job cancels the browser download', async () => {
  const { q, calls } = setup();
  const a = await q.enqueue(direct(1));
  await q.cancel(a.id);
  assert.deepEqual(calls.cancelDl, [100]);
  // The browser then reports interrupted; it must not create history.
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' } });
  assert.equal((await q.getHistory()).length, 0);
});

test('Save As dialog dismissed → cancelled, not failed', async () => {
  const { q } = setup();
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
  assert.equal((await q.listActive()).length, 0);
  assert.equal((await q.getHistory()).length, 0);
});

test('history capped at HISTORY_CAP, newest first', async () => {
  assert.equal(HISTORY_CAP, 200);
  const { q, deps } = setup();
  deps.local.data.history = Array.from({ length: 200 }, (_, i) => ({ id: 'old' + i, name: 'old', ok: true }));
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  const h = await q.getHistory();
  assert.equal(h.length, 200);
  assert.equal(h[0].name, 'Video 1');
  assert.equal(h.at(-1).id, 'old198');
});

test('keepHistory false writes nothing', async () => {
  const { q, deps } = setup({ keepHistory: false });
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.equal(deps.local.data.history, undefined);
});

test('retry re-enqueues the stored request', async () => {
  const { q, calls } = setup();
  const a = await q.enqueue(hls(1));
  await q.handleHlsFinished({ requestId: a.id, ok: false, error: 'boom' });
  const [entry] = await q.getHistory();
  const again = await q.retry(entry.id);
  assert.equal(again.sourceId, 'h1');
  assert.equal(calls.offStart.length, 2);
  await q.clearHistory();
  assert.equal((await q.getHistory()).length, 0);
});

test('rehydrate after SW restart: restores jobs, re-polls direct, starts queued', async () => {
  const first = setup({ maxConcurrent: 1 });
  await first.q.enqueue(direct(1)); await first.q.enqueue(direct(2));
  // New queue instance over the same storage = service worker restarted.
  const calls2 = { download: [] };
  const q2 = createQueue({
    ...first.deps,
    downloads: {
      ...first.deps.downloads,
      async download(o) { calls2.download.push(o); return 200; },
      async search({ id }) { return id === 100 ? [{ id: 100, state: 'complete', bytesReceived: 9, totalBytes: 9 }] : []; },
    },
  });
  await q2.rehydrate();
  // Job 1 finished while the SW was down → done; job 2 starts in the freed slot.
  const act = await q2.listActive();
  assert.equal(act.length, 1);
  assert.equal(act[0].sourceId, 's2');
  assert.equal(act[0].state, 'running');
  assert.equal(calls2.download.length, 1);
});

/** Three queued direct jobs written straight to storage (as after a SW restart). */
async function seedQueued(deps, n) {
  for (let i = 1; i <= n; i++) {
    const req = direct(i);
    await deps.storage.set({ ['job:j' + i]: {
      id: 'j' + i, seq: i, createdAt: 1000 + i, kind: 'direct', sourceId: req.sourceId, tabId: 1,
      option: req.option, mode: 'av', filename: req.filename, saveAs: false, meta: req.meta,
      request: req, state: 'queued', progress: { done: 0, total: 0, bytes: 0 },
      downloadId: null, blobUrl: null, sizeBytes: null, error: null,
    } });
  }
}

test('a failing start never makes the pump start another job twice', async () => {
  const { q, deps, calls } = setup({ maxConcurrent: 4 });
  const real = deps.downloads.download;
  deps.downloads.download = async (opts) => {
    if (opts.url.endsWith('/1.mp4')) { calls.download.push(opts); throw new Error('boom'); }
    return real(opts);
  };
  await seedQueued(deps, 3);
  await q.rehydrate();
  const urls = calls.download.map((o) => o.url);
  assert.deepEqual(urls, ['https://x.test/1.mp4', 'https://x.test/2.mp4', 'https://x.test/3.mp4']);
  assert.deepEqual(await states(q), { s2: 'running', s3: 'running' });
});

test('pump() starts queued jobs after maxConcurrent is raised', async () => {
  const settings = { maxConcurrent: 1 };
  const { q, deps, calls } = setup();
  deps.getSettings = async () => ({ notify: true, keepHistory: true, ...settings });
  await q.enqueue(direct(1)); await q.enqueue(direct(2));
  assert.equal(calls.download.length, 1);
  settings.maxConcurrent = 3;
  await q.pump();
  assert.deepEqual(await states(q), { s1: 'running', s2: 'running' });
});

test('reconcileHls fails busy hls jobs the offscreen document no longer runs', async () => {
  const { q } = setup();
  await q.enqueue(hls(1));
  const [job] = await q.listActive();
  // Started just now: within the grace period, left alone.
  await q.reconcileHls([], job.startedAt + 1000);
  assert.deepEqual(await states(q), { h1: 'running' });
  // Still running in offscreen: left alone.
  await q.reconcileHls([job.id], job.startedAt + 60_000);
  assert.deepEqual(await states(q), { h1: 'running' });
  // Lost: failed, with history.
  await q.reconcileHls([], job.startedAt + 60_000);
  assert.deepEqual(await states(q), {});
  const [entry] = await q.getHistory();
  assert.equal(entry.ok, false);
  assert.match(entry.error, /stopped unexpectedly/);
});

test('notify gets the downloadId of the finished job', async () => {
  const { q, calls, deps } = setup();
  deps.notify = (title, msg, jobId, downloadId) => calls.notify.push({ jobId, downloadId });
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.equal(calls.notify[0].downloadId, 100);
});

test('direct download refused by the server retries through offscreen fetch', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'SERVER_FAILED' } });
  assert.deepEqual(calls.offFetch, [job.id]);
  let [j] = await q.listActive();
  assert.equal(j.state, 'running');
  assert.equal(j.viaOffscreen, true);
  assert.equal(j.downloadId, null);
  await q.handleHlsProgress({ requestId: job.id, done: 0, total: 1000, bytes: 500 });
  [j] = await q.listActive();
  assert.deepEqual(j.progress, { done: 0, total: 1000, bytes: 500 });
  await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x', sizeBytes: 1000 });
  assert.equal(calls.download.at(-1).url, 'blob:x');
  assert.equal(calls.download.at(-1).filename, 'f1.mp4');
  await q.handleDownloadChanged({ id: 101, state: { current: 'complete' } });
  assert.deepEqual(await states(q), {});
  assert.ok(calls.revoke.includes('blob:x'));
  const [entry] = await q.getHistory();
  assert.equal(entry.ok, true);
  assert.equal(entry.sizeBytes, 1000);
});

test('offscreen fallback happens once, and only for server errors', async () => {
  const { q, calls } = setup();
  await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  assert.equal(calls.offFetch, undefined);
  assert.equal((await q.getHistory())[0].error, 'NETWORK_FAILED');

  const job = await q.enqueue(direct(2));
  await q.handleDownloadChanged({ id: 101, state: { current: 'interrupted' }, error: { current: 'SERVER_FORBIDDEN' } });
  await q.handleHlsFinished({ requestId: job.id, ok: false, error: 'HTTP 403' });
  assert.equal(calls.offFetch.length, 1);
  assert.equal((await q.getHistory())[0].error, 'HTTP 403');
});

test('a host that only worked through the offscreen fetch goes there first next time', async () => {
  const { q, calls } = setup();
  const one = await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'SERVER_FAILED' } });
  await q.handleHlsFinished({ requestId: one.id, ok: true, blobUrl: 'blob:1', sizeBytes: 10 });
  await q.handleDownloadChanged({ id: 101, state: { current: 'complete' } });
  assert.equal(calls.download.length, 2); // the refused try, then the blob

  const two = await q.enqueue(direct(2)); // same host: no doomed browser download
  assert.equal(calls.download.length, 2);
  assert.deepEqual(calls.offFetch, [one.id, two.id]);
  const [j] = await q.listActive();
  assert.equal(j.viaOffscreen, true);

  await q.enqueue({ ...direct(3), option: { id: 'o3', url: 'https://other.test/3.mp4' } });
  assert.equal(calls.download.at(-1).url, 'https://other.test/3.mp4'); // other hosts as before
});

test('a fallback that also fails does not mark the host', async () => {
  const { q, calls } = setup();
  const one = await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'SERVER_FAILED' } });
  await q.handleHlsFinished({ requestId: one.id, ok: false, error: 'HTTP 403' });
  await q.enqueue(direct(2));
  assert.equal(calls.download.at(-1).url, 'https://x.test/2.mp4');
});

test('cancelling an offscreen-fetched direct job cancels it in offscreen', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(direct(1));
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'SERVER_FAILED' } });
  await q.cancel(job.id);
  assert.deepEqual(calls.offCancel, [job.id]);
  assert.deepEqual(await states(q), {});
});

// ---- MP3 conversion of a file: fetched + converted in the offscreen document

const mp3File = (n) => ({
  sourceId: 'm' + n, tabId: 1, mode: 'audio', filename: 'm' + n + '.mp3', saveAs: false,
  option: { id: 'om' + n, url: 'https://x.test/' + n + '.mp4', container: 'MP3', mp3Kbps: 192, group: 'audio' },
  meta: { name: 'Song ' + n, thumbnail: null, site: 'x.test' },
});

test('an MP3 conversion of a file runs in the offscreen document, not chrome.downloads', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(mp3File(1));
  assert.equal(job.kind, 'convert');
  assert.deepEqual(calls.offFetch, [job.id]);
  assert.equal(calls.download.length, 0);
});

test('ffmpeg jobs run one at a time: conversions wait for a running stream', async () => {
  const { q, calls } = setup({ maxConcurrent: 3 });
  await q.enqueue(hls(1)); await q.enqueue(mp3File(2)); await q.enqueue(direct(3));
  assert.deepEqual(await states(q), { h1: 'running', m2: 'queued', s3: 'running' });
  assert.equal(calls.offFetch, undefined);
});

test('conversion progress keeps the ratio while converting', async () => {
  const { q } = setup();
  const job = await q.enqueue(mp3File(1));
  await q.handleHlsProgress({ requestId: job.id, phase: 'muxing', ratio: 0.4 });
  const [j] = await q.listActive();
  assert.equal(j.state, 'muxing');
  assert.equal(j.progress.ratio, 0.4);
});

// ---- DASH: stream download through the offscreen ffmpeg job

const dash = (n, o = {}) => ({
  sourceId: 'd' + n, tabId: 1, mode: 'av', filename: 'd' + n + '.mp4', saveAs: false,
  option: { id: 'od' + n, dashUrl: 'https://x.test/' + n + '.mpd', dashVideo: '0/0/1', dashAudio: '0/1/0', container: 'MP4', ...o },
  meta: { name: 'Dash ' + n, thumbnail: null, site: 'x.test' },
});

test('a DASH quality is a dash job started in the offscreen document', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(dash(1));
  assert.equal(job.kind, 'dash');
  assert.deepEqual(calls.offStart, [job.id]);
  assert.equal(calls.download.length, 0);
});

test('a DASH MP3 row is a dash job too', async () => {
  const { q } = setup();
  const job = await q.enqueue(dash(1, { container: 'MP3', mp3Kbps: 192, dashVideo: null }));
  assert.equal(job.kind, 'dash');
});

test('DASH and HLS jobs share ffmpeg: one at a time', async () => {
  const { q, calls } = setup({ maxConcurrent: 3 });
  await q.enqueue(dash(1)); await q.enqueue(hls(2));
  assert.deepEqual(await states(q), { d1: 'running', h2: 'queued' });
  assert.equal(calls.offStart.length, 1);
});

// ---- live recordings ----------------------------------------------------------
const live = (n, extra = {}) => ({
  sourceId: 'l' + n, tabId: 1, mode: 'av', filename: 'Vids/Live ' + n + '.mp4', saveAs: true,
  option: { id: 'ol' + n, hlsVariantUrl: 'https://x.test/live' + n + '.m3u8', hlsAudioUrl: null, live: true },
  meta: { name: 'Live ' + n, thumbnail: null, site: 'x.test' }, ...extra,
});

test('partFilename: one-part recordings keep the plain name', () => {
  assert.equal(partFilename('a/T.mp4', 2, false), 'a/T (part 2).mp4');
  assert.equal(partFilename('a/T.mp4', 1, false), 'a/T (part 1).mp4');
  assert.equal(partFilename('a/T.mp4', 1, true), 'a/T.mp4');
});

test('a live job records at once, past maxConcurrent', async () => {
  const { q, calls } = setup({ maxConcurrent: 1 });
  await q.enqueue(direct(1));
  const job = await q.enqueue(live(1));
  assert.equal(job.kind, 'live');
  assert.equal(job.state, 'recording');
  assert.deepEqual(calls.offRecord, [job.id]);
  assert.deepEqual(await states(q), { s1: 'running', l1: 'recording' });
});

test('a recording takes no slot and no ffmpeg turn: a stream download still starts', async () => {
  const { q, calls } = setup({ maxConcurrent: 1 });
  await q.enqueue(live(1));
  await q.enqueue(hls(1));
  assert.deepEqual(await states(q), { l1: 'recording', h1: 'running' });
  assert.equal(calls.offStart.length, 1);
});

test('recording progress updates the job', async () => {
  const { q } = setup();
  const job = await q.enqueue(live(1));
  const before = Date.now();
  await q.handleRecProgress({ requestId: job.id, seconds: 12, bytes: 3000, part: 1 });
  const [j] = await q.listActive();
  const { at, ...rest } = j.progress;
  assert.deepEqual(rest, { seconds: 12, bytes: 3000, part: 1 });
  // When it arrived: the popup's timer runs on from there.
  assert.ok(at >= before && at <= Date.now(), 'progress.at is the time of the update');
});

test('parts save without Save As; the browser download ending revokes the blob', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(live(1));
  await q.handleRecPart({ requestId: job.id, part: 1, blobUrl: 'blob:p1', sizeBytes: 100, last: false });
  assert.deepEqual(calls.download.at(-1), { url: 'blob:p1', filename: 'Vids/Live 1 (part 1).mp4', saveAs: false });
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.deepEqual(calls.revoke, ['blob:p1']);
  const [j] = await q.listActive();
  assert.equal(j.state, 'recording');
  assert.deepEqual(j.parts.map((p) => [p.n, p.state]), [[1, 'saved']]);
});

test('stop asks the recorder to finish; done once the last part is saved', async () => {
  const { q, calls, deps } = setup();
  const job = await q.enqueue(live(1));
  await q.stop(job.id);
  assert.deepEqual(calls.offStop, [job.id]);
  await q.handleRecPart({ requestId: job.id, part: 1, blobUrl: 'blob:p1', sizeBytes: 100, last: false });
  await q.handleRecPart({ requestId: job.id, part: 2, blobUrl: 'blob:p2', sizeBytes: 50, last: true });
  assert.equal(calls.download.at(-1).filename, 'Vids/Live 1 (part 2).mp4');
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  await q.handleHlsFinished({ requestId: job.id, ok: true });
  assert.equal((await q.listActive())[0].state, 'saving');
  await q.handleDownloadChanged({ id: 101, state: { current: 'complete' } });
  assert.deepEqual(await q.listActive(), []);
  const [h] = (await deps.local.get('history')).history;
  assert.equal(h.ok, true);
  assert.equal(h.live, true);
  assert.equal(h.sizeBytes, 150);
  assert.equal(h.downloadId, 101);
  assert.equal(h.filename, 'Vids/Live 1 (part 2).mp4');
  assert.equal(calls.notify.at(-1).title, 'Recording saved (2 parts)');
});

test('a one-part recording is saved under the plain name', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(live(1));
  await q.handleRecPart({ requestId: job.id, part: 1, blobUrl: 'blob:p1', sizeBytes: 100, last: true });
  assert.equal(calls.download.at(-1).filename, 'Vids/Live 1.mp4');
  await q.handleHlsFinished({ requestId: job.id, ok: true });
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.equal(calls.notify.at(-1).title, 'Recording saved');
});

test('a failed part save keeps recording; history says how many parts saved', async () => {
  const { q, deps } = setup();
  const job = await q.enqueue(live(1));
  await q.handleRecPart({ requestId: job.id, part: 1, blobUrl: 'blob:p1', sizeBytes: 100, last: false });
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'FILE_NO_SPACE' } });
  assert.equal((await q.listActive())[0].state, 'recording');
  await q.handleRecPart({ requestId: job.id, part: 2, blobUrl: 'blob:p2', sizeBytes: 50, last: true });
  await q.handleHlsFinished({ requestId: job.id, ok: true });
  await q.handleDownloadChanged({ id: 101, state: { current: 'complete' } });
  const [h] = (await deps.local.get('history')).history;
  assert.equal(h.ok, false);
  assert.equal(h.error, '1 of 2 parts saved');
});

test('nothing recorded: the recorder error ends the job', async () => {
  const { q, deps } = setup();
  const job = await q.enqueue(live(1));
  await q.handleHlsFinished({ requestId: job.id, ok: false, error: 'Nothing was recorded' });
  assert.deepEqual(await q.listActive(), []);
  const [h] = (await deps.local.get('history')).history;
  assert.equal(h.error, 'Nothing was recorded');
});

test('a recording the offscreen document lost fails with the spec message', async () => {
  const { q, deps } = setup();
  const job = await q.enqueue(live(1));
  await q.reconcileHls([], job.startedAt + HLS_LOST_GRACE_MS + 1);
  assert.deepEqual(await q.listActive(), []);
  const [h] = (await deps.local.get('history')).history;
  assert.equal(h.error, 'Recording stopped unexpectedly — parts already saved are kept');
});

test('live history entries cannot be retried', async () => {
  const { q, deps } = setup();
  const job = await q.enqueue(live(1));
  await q.handleHlsFinished({ requestId: job.id, ok: false, error: 'Nothing was recorded' });
  const [h] = (await deps.local.get('history')).history;
  await assert.rejects(q.retry(h.id));
});

test('a history write that fails (storage full) still notifies and starts the next job', async () => {
  const { q, deps, calls } = setup({ maxConcurrent: 1 });
  const set = deps.local.set.bind(deps.local);
  deps.local.set = async (obj) => { if ('history' in obj) throw new Error('QUOTA_BYTES quota exceeded'); return set(obj); };
  await q.enqueue(direct(1)); await q.enqueue(direct(2));
  assert.deepEqual(await states(q), { s1: 'running', s2: 'queued' });
  await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
  assert.deepEqual(await states(q), { s2: 'running' });
  assert.equal(calls.notify.length, 1);
});

/** A stream job left in 'saving' with no download id: the service worker died mid-save. */
async function stuckInSaving() {
  const { q, deps, calls } = setup();
  const job = await q.enqueue(hls(1));
  deps.downloads.download = () => new Promise(() => {}); // the worker dies before this answers
  q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/9', sizeBytes: 10 });
  await sleep(20);
  // Read through a fresh queue: this one is stuck waiting on that download.
  const [j] = await createQueue(deps).listActive();
  assert.equal(j.state, 'saving');
  assert.equal(j.downloadId, null);
  return { deps, calls, job };
}

test('after a worker restart, a save that never got its download id is picked up again', async () => {
  const { deps, calls, job } = await stuckInSaving();
  deps.downloads.download = async (opts) => { calls.download.push(opts); return 777; };
  const q2 = createQueue(deps);
  await q2.rehydrate();
  const [j] = await q2.listActive();
  assert.equal(j.id, job.id);
  assert.equal(j.downloadId, 777);
  assert.equal(calls.download.at(-1).url, 'blob:x/9');
});

test('after a worker restart, a save the browser did start is adopted, not saved twice', async () => {
  const { deps, calls } = await stuckInSaving();
  const before = calls.download.length;
  deps.downloads.search = async (q) => (q.url === 'blob:x/9' ? [{ id: 555, state: 'in_progress', url: 'blob:x/9' }] : []);
  deps.downloads.download = async (opts) => { calls.download.push(opts); return 999; };
  const q2 = createQueue(deps);
  await q2.rehydrate();
  const [j] = await q2.listActive();
  assert.equal(j.downloadId, 555);
  assert.equal(calls.download.length, before);
});
