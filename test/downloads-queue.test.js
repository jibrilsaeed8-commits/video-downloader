import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue, HISTORY_CAP } from '../background/downloads.js';
import { sleep } from './helpers/async.js';
import { setup, direct, hls, states } from './helpers/queue-fixture.js';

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

test('Firefox: Save As dialog dismissed rejects download() → cancelled, not failed', async () => {
  const dismissed = { message: 'Download canceled by the user' }; // Firefox's own text
  for (const start of [
    async (q) => { await q.enqueue({ ...direct(1), saveAs: true }); },
    async (q) => {
      const job = await q.enqueue({ ...hls(1), saveAs: true });
      await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 10 });
    },
  ]) {
    const { q, deps, calls } = setup();
    let asked = 0;
    deps.downloads.download = async () => { asked++; throw dismissed; };
    await start(q);
    assert.equal(asked, 1, 'the dialog opens once');
    assert.equal(calls.changes.at(-1).state, 'cancelled');
    assert.equal((await q.listActive()).length, 0);
    assert.equal((await q.getHistory()).length, 0);
  }
});

test('Firefox: Save As dialog dismissed after a worker restart is cancelled too', async () => {
  const { deps, calls } = await stuckInSaving({ saveAs: true });
  deps.downloads.download = async () => { throw new Error('Download canceled by the user'); };
  const q2 = createQueue(deps);
  await q2.rehydrate();
  assert.equal(calls.changes.at(-1).state, 'cancelled');
  assert.deepEqual(calls.revoke, ['blob:x/9']);
  assert.equal((await q2.getHistory()).length, 0);
});

test('any other error from download() is still a failure, with Save As on', async () => {
  const { q, deps } = setup();
  deps.downloads.download = async () => { throw new Error('Invalid URL'); };
  await q.enqueue({ ...direct(1), saveAs: true });
  const [h] = await q.getHistory();
  assert.equal(h.ok, false);
  assert.equal(h.error, 'Invalid URL');
});

test('a finished stream or MP3 whose name is refused is saved under a plain name', async () => {
  for (const [filename, plain] of [['Vids/h1.mp4', 'download.mp4'], ['Vids/h1.mp3', 'download.mp3'], ['odd', 'download']]) {
    const { q, deps, calls } = setup();
    const job = await q.enqueue({ ...hls(1), filename });
    deps.downloads.download = async (opts) => {
      calls.download.push(opts);
      if (opts.filename !== plain) throw new Error('Invalid filename');
      return 100;
    };
    await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 10 });
    assert.deepEqual(calls.download.map((d) => d.filename), [filename, plain]);
    assert.deepEqual(calls.revoke, []);
    await q.handleDownloadChanged({ id: 100, state: { current: 'complete' } });
    const [h] = await q.getHistory();
    assert.equal(h.ok, true);
    assert.equal(h.filename, plain);
  }
});

test('a finished stream that breaks off over its name is saved under a plain name once', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(hls(1));
  await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 10 });
  const broke = (id) => q.handleDownloadChanged({ id, state: { current: 'interrupted' }, error: { current: 'FILE_FAILED' } });
  await broke(100);
  assert.equal(calls.download.at(-1).filename, 'download.mp4');
  assert.deepEqual(calls.revoke, []);
  await broke(101);
  assert.equal(calls.download.length, 2);
  assert.deepEqual(calls.revoke, ['blob:x/1']);
  assert.equal((await q.getHistory())[0].error, 'FILE_FAILED');
});

test('with Save As on, a file that breaks off does not open the dialog again', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue({ ...hls(1), saveAs: true });
  await q.handleHlsFinished({ requestId: job.id, ok: true, blobUrl: 'blob:x/1', sizeBytes: 10 });
  await q.handleDownloadChanged({ id: 100, state: { current: 'interrupted' }, error: { current: 'FILE_FAILED' } });
  assert.equal(calls.download.length, 1);
  assert.equal((await q.getHistory())[0].ok, false);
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

test('retry cleans a name an older version stored, folder and all', async () => {
  const { q } = setup();
  const a = await q.enqueue({ ...hls(1), filename: 'Clips/.NET \u{1F468}\u200D\u{1F469} talk.mp4' });
  await q.handleHlsFinished({ requestId: a.id, ok: false, error: 'boom' });
  const [entry] = await q.getHistory();
  const again = await q.retry(entry.id);
  assert.equal(again.filename, 'Clips/_.NET \u{1F468}\u{1F469} talk.mp4');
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
async function stuckInSaving(extra = {}) {
  const { q, deps, calls } = setup();
  const job = await q.enqueue({ ...hls(1), ...extra });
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
