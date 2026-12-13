import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeHls } from '../background/hls-probe.js';

function fakeFetch(map) {
  return async (url) => {
    const body = map[url];
    if (body === undefined) return new Response('nope', { status: 404 });
    if (typeof body === 'number') return new Response('x', { status: body });
    return new Response(body, { status: 200 });
  };
}

const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n#EXTINF:3.5,\nb.ts\n#EXT-X-ENDLIST';

test('media playlist: duration is the sum of EXTINF', async () => {
  const r = await probeHls('https://h.test/m.m3u8', fakeFetch({ 'https://h.test/m.m3u8': MEDIA }));
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'media');
  assert.equal(r.duration, 7.5);
  assert.equal(r.segments, 2);
  assert.equal(r.live, false);
  assert.equal(r.encrypted, false);
});

test('master: duration/encrypted/live come from the first variant', async () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900,RESOLUTION=640x360\nv.m3u8';
  const r = await probeHls('https://h.test/master.m3u8', fakeFetch({
    'https://h.test/master.m3u8': master, 'https://h.test/v.m3u8': MEDIA,
  }));
  assert.equal(r.kind, 'master');
  assert.equal(r.variants.length, 1);
  assert.equal(r.duration, 7.5);
  assert.equal(r.segments, 2);
});

test('403 → ok:false, never throws', async () => {
  const r = await probeHls('https://h.test/x.m3u8', fakeFetch({ 'https://h.test/x.m3u8': 403 }));
  assert.deepEqual(r, { ok: false });
  const r2 = await probeHls('https://h.test/y.m3u8', async () => { throw new TypeError('net'); });
  assert.deepEqual(r2, { ok: false });
});

test('AES key → encrypted', async () => {
  const body = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST';
  const r = await probeHls('https://h.test/e.m3u8', fakeFetch({ 'https://h.test/e.m3u8': body }));
  assert.equal(r.encrypted, true);
});

test('probeHls gives up on a server that never answers', async () => {
  let deadline = false;
  const hang = (url, init) => new Promise((_, reject) => {
    deadline = Boolean(init && init.signal);
    if (deadline) init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    else setTimeout(() => reject(new Error('test: the probe set no deadline')), 200);
  });
  const r = await probeHls('https://h.test/slow.m3u8', hang, 30);
  assert.equal(r.ok, false);
  assert.ok(deadline, 'the request had a deadline');
});
