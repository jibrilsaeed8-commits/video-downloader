import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeHls } from '../background/hls-probe.js';

// --- a tiny fMP4 init segment (ftyp + moov) for the EXT-X-MAP tests ---
function box(type, body) {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, 8);
  return out;
}
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
function trak(kind, w, h) {
  const tkhd = new Uint8Array(84);
  const dv = new DataView(tkhd.buffer);
  dv.setUint32(76, w * 65536);
  dv.setUint32(80, h * 65536);
  const hdlr = new Uint8Array(24);
  hdlr.set(new TextEncoder().encode(kind), 8);
  return box('trak', cat(box('tkhd', tkhd), box('mdia', box('hdlr', hdlr))));
}
const mvhd = box('mvhd', new Uint8Array(96));
const initOf = (...traks) => cat(box('ftyp', new Uint8Array(8)), box('moov', cat(mvhd, ...traks)));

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

// --- one-quality fMP4 playlists: size and tracks from the init segment ---

/** A fetch that serves Range requests on byte bodies and records them. */
function rangeFetch(map, seen = []) {
  return async (url, init = {}) => {
    const range = init.headers && (init.headers.Range || init.headers.range);
    seen.push([url, range || null]);
    const body = map[url];
    if (body === undefined) return new Response('nope', { status: 404 });
    if (typeof body === 'string') return new Response(body, { status: 200 });
    const m = range && /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!m) return new Response(body, { status: 200 });
    return new Response(body.subarray(Number(m[1]), Number(m[2]) + 1), { status: 206 });
  };
}

const FMP4 = (mapAttrs) => '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n'
  + `#EXT-X-MAP:URI="media.m4s"${mapAttrs}\n`
  + '#EXTINF:2,\n#EXT-X-BYTERANGE:1000@200\nmedia.m4s\n#EXTINF:0.4,\n#EXT-X-BYTERANGE:500@1200\nmedia.m4s\n#EXT-X-ENDLIST';

test('media playlist with an fMP4 init: the video size and the audio track come from it', async () => {
  const init = initOf(trak('vide', 1080, 1920));
  const file = cat(init, new Uint8Array(1700 - init.length));
  const seen = [];
  const r = await probeHls('https://h.test/hd.m3u8', rangeFetch({
    'https://h.test/hd.m3u8': FMP4(`,BYTERANGE="${init.length}@0"`), 'https://h.test/media.m4s': file,
  }, seen));
  assert.equal(r.kind, 'media');
  assert.equal(r.width, 1080);
  assert.equal(r.height, 1920);
  assert.equal(r.hasAudio, false);
  assert.deepEqual(seen[1], ['https://h.test/media.m4s', `bytes=0-${init.length - 1}`]);
});

test('media playlist with byte ranges throughout: the exact size is known', async () => {
  const init = initOf(trak('vide', 640, 360), trak('soun', 0, 0));
  const r = await probeHls('https://h.test/a.m3u8', rangeFetch({
    'https://h.test/a.m3u8': FMP4(`,BYTERANGE="${init.length}@0"`), 'https://h.test/media.m4s': cat(init, new Uint8Array(2000)),
  }));
  assert.equal(r.hasAudio, true);
  assert.equal(r.bytes, init.length + 1000 + 500);
});

test('an init with no byte range is read from the start, 64 KB at most', async () => {
  const init = initOf(trak('vide', 1280, 720));
  const seen = [];
  const r = await probeHls('https://h.test/b.m3u8', rangeFetch({
    'https://h.test/b.m3u8': FMP4(''), 'https://h.test/media.m4s': cat(init, new Uint8Array(100)),
  }, seen));
  assert.equal(r.height, 720);
  assert.deepEqual(seen[1], ['https://h.test/media.m4s', 'bytes=0-65535']);
});

test('the init failing to load leaves the probe ok, with no size', async () => {
  const r = await probeHls('https://h.test/c.m3u8', rangeFetch({ 'https://h.test/c.m3u8': FMP4(',BYTERANGE="100@0"') }));
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'media');
  assert.equal(r.height, undefined);
});

test('a TS media playlist fetches nothing more', async () => {
  const seen = [];
  await probeHls('https://h.test/m.m3u8', rangeFetch({ 'https://h.test/m.m3u8': MEDIA }, seen));
  assert.equal(seen.length, 1);
});

test('a live playlist gets no size: it keeps growing', async () => {
  const init = initOf(trak('vide', 640, 360));
  const live = FMP4(`,BYTERANGE="${init.length}@0"`).replace('#EXT-X-ENDLIST', '');
  const r = await probeHls('https://h.test/live.m3u8', rangeFetch({
    'https://h.test/live.m3u8': live, 'https://h.test/media.m4s': cat(init, new Uint8Array(2000)),
  }));
  assert.equal(r.live, true);
  assert.equal(r.bytes, undefined);
  assert.equal(r.height, 360);
});
