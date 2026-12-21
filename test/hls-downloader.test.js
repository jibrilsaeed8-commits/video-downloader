import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBytes, downloadSegments } from '../offscreen/hls-downloader.js';
import { sleep } from './helpers/async.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function respond(status, body = 'x') {
  return new Response(status === 204 ? null : body, { status });
}

test('fetchBytes retries 503 then succeeds', async () => {
  let calls = 0;
  globalThis.fetch = async () => (++calls < 3 ? respond(503) : respond(200, 'ok'));
  const buf = await fetchBytes('https://x/a', {}, { retries: 3, baseDelayMs: 1 });
  assert.equal(new TextDecoder().decode(buf), 'ok');
  assert.equal(calls, 3);
});

test('fetchBytes does not retry 404', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return respond(404); };
  await assert.rejects(fetchBytes('https://x/a', {}, { retries: 3, baseDelayMs: 1, what: 'Segment 0' }), /Segment 0 fetch failed: 404/);
  assert.equal(calls, 1);
});

test('fetchBytes retries network errors', async () => {
  let calls = 0;
  globalThis.fetch = async () => { if (++calls === 1) throw new TypeError('network'); return respond(200, 'y'); };
  await fetchBytes('https://x/a', {}, { retries: 2, baseDelayMs: 1 });
  assert.equal(calls, 2);
});

test('downloadSegments delivers every segment with its index and sends Range', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => respond(200, url + '|' + (init.headers.Range || ''));
  const got = {};
  await downloadSegments({
    segments: [
      { url: 's0' },
      { url: 's1', byteRange: { offset: 100, length: 50 } },
      { url: 's2' },
    ],
    concurrency: 2,
    retries: 0,
    onSegment: (i, bytes) => { got[i] = new TextDecoder().decode(bytes); },
    onFetched: (n) => seen.push(n),
  });
  assert.deepEqual(got, { 0: 's0|', 1: 's1|bytes=100-149', 2: 's2|' });
  assert.equal(seen.length, 3);
});

test('downloadSegments: one fatal error stops the other workers and is rethrown', async () => {
  let started = 0;
  globalThis.fetch = async (url, init) => {
    started++;
    if (url === 's1') return respond(403);
    await new Promise((r, j) => {
      const t = setTimeout(r, 20);
      init.signal.addEventListener('abort', () => { clearTimeout(t); j(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    });
    return respond(200);
  };
  const segments = Array.from({ length: 50 }, (_, i) => ({ url: 's' + i }));
  await assert.rejects(
    downloadSegments({ segments, concurrency: 2, retries: 0, onSegment: () => {} }),
    /Segment 1 fetch failed: 403/,
  );
  assert.ok(started < 10, 'workers kept fetching after failure: ' + started);
});

test('downloadSegments: external abort rejects with cancelled', async () => {
  const ctrl = new AbortController();
  globalThis.fetch = async (_u, init) => new Promise((_r, j) => {
    init.signal.addEventListener('abort', () => j(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const p = downloadSegments({ segments: [{ url: 'a' }, { url: 'b' }], signal: ctrl.signal, retries: 0, onSegment: () => {} });
  ctrl.abort();
  await assert.rejects(p, /cancelled/);
});

/** A fetch that never answers until it is aborted. */
const hangingFetch = (counter) => (url, init) => new Promise((_, reject) => {
  counter.calls++;
  init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
});

test('fetchBytes gives up on a request that stalls, and retries it', async () => {
  const c = { calls: 0 };
  globalThis.fetch = hangingFetch(c);
  await assert.rejects(fetchBytes('https://x/a', {}, { retries: 1, baseDelayMs: 1, stallMs: 30, what: 'Segment 3' }), /Segment 3 stalled/);
  assert.equal(c.calls, 2);
});

test('fetchBytes: a body that keeps arriving is never cut off, however long it takes', async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({
    async start(ctrl) {
      for (let i = 0; i < 6; i++) { await sleep(20); ctrl.enqueue(new Uint8Array([65 + i])); }
      ctrl.close();
    },
  }));
  const buf = await fetchBytes('https://x/a', {}, { retries: 0, stallMs: 60 });
  assert.equal(new TextDecoder().decode(buf), 'ABCDEF');
});

test('fetchBytes: cancelling still wins over a stall', async () => {
  const c = { calls: 0 };
  globalThis.fetch = hangingFetch(c);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 10);
  await assert.rejects(fetchBytes('https://x/a', { signal: ctrl.signal }, { retries: 3, stallMs: 1000 }), (e) => e.name === 'AbortError');
});
