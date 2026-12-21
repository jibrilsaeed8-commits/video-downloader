import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, direct, states } from './helpers/queue-fixture.js';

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
