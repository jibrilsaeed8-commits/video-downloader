import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partFilename, HLS_LOST_GRACE_MS } from '../background/downloads.js';
import { setup, direct, hls, states } from './helpers/queue-fixture.js';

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
