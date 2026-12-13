import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNonMediaType, checkFile } from '../background/file-check.js';
import { classifyMedia } from '../background/media-utils.js';
import { buildSources } from '../background/sources.js';
import { DEFAULT_SETTINGS } from '../background/settings.js';

test('isNonMediaType: web pages, JSON, scripts, XML, images', () => {
  for (const ct of ['text/html', 'text/html; charset=utf-8', 'application/json', 'application/javascript',
    'text/javascript', 'application/xml', 'text/xml', 'image/jpeg', 'text/css']) {
    assert.equal(isNonMediaType(ct), true, ct);
  }
  for (const ct of ['video/mp4', 'video/webm', 'audio/mp4', 'application/octet-stream', 'binary/octet-stream', '', null]) {
    assert.equal(isNonMediaType(ct), false, String(ct));
  }
});

test('classifyMedia: a .mp4 address that serves a web page is not a video', () => {
  assert.equal(classifyMedia('https://x.test/watch.mp4', 'text/html'), null);
  assert.equal(classifyMedia('https://x.test/clip.mp4', 'application/json'), null);
  assert.equal(classifyMedia('https://x.test/clip.mp4', 'application/octet-stream'), 'progressive');
  assert.equal(classifyMedia('https://x.test/clip.mp4', null), 'progressive');
  // Playlists are often served as text/plain: still HLS.
  assert.equal(classifyMedia('https://x.test/master.m3u8', 'text/plain'), 'hls');
});

function fakeFetch(status, headers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, headers: new Map(Object.entries(headers)) };
  };
  fn.calls = calls;
  return fn;
}

test('checkFile: asks for one byte, reads type and full size from Content-Range', async () => {
  const f = fakeFetch(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 0-0/52428800' });
  assert.deepEqual(await checkFile('https://x.test/a.mp4', f), { contentType: 'video/mp4', contentLength: 52428800, notMedia: false });
  assert.equal(f.calls[0].init.headers.Range, 'bytes=0-0');
});

test('checkFile: a web page is flagged notMedia; a 200 uses Content-Length', async () => {
  const f = fakeFetch(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '1071000' });
  assert.deepEqual(await checkFile('https://x.test/watch', f), { contentType: 'text/html; charset=utf-8', contentLength: 1071000, notMedia: true });
});

test('checkFile: refused or unreachable → null (unknown, card stays)', async () => {
  assert.equal(await checkFile('https://x.test/a.mp4', fakeFetch(403, {})), null);
  assert.equal(await checkFile('https://x.test/a.mp4', async () => { throw new Error('offline'); }), null);
});

test('buildSources: file captures that turned out to be web pages get no card', () => {
  const ctx = { settings: DEFAULT_SETTINGS, hls: {}, mainVideo: null, renames: {}, hidden: new Set(), pageTitle: 'Page', favicon: null, reveal: false };
  const base = { kind: 'progressive', foundAt: 1, source: 'dom', extractor: false, pageUrl: 'https://site.test/v' };
  const { sources, hiddenCount } = buildSources([
    { ...base, id: 'a', url: 'https://site.test/watch', notMedia: true },
    { ...base, id: 'b', url: 'https://site.test/page.mp4', contentType: 'text/html' },
    { ...base, id: 'c', url: 'https://cdn.site.test/real.mp4', contentType: 'video/mp4', contentLength: 9_000_000 },
  ], ctx);
  assert.deepEqual(sources.map((s) => s.urls[0]), ['https://cdn.site.test/real.mp4']);
  assert.equal(hiddenCount, 0, 'not even counted as hidden: they are not videos');
});

test('checkFile: an audio file (e.g. a UI sound with no file ending) is flagged notMedia', async () => {
  for (const ct of ['audio/mpeg', 'audio/ogg; codecs=opus', 'AUDIO/WAV']) {
    const f = fakeFetch(206, { 'content-type': ct, 'content-range': 'bytes 0-0/4321' });
    assert.equal((await checkFile('https://x.test/sound?id=1', f)).notMedia, true, ct);
  }
  const v = fakeFetch(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 0-0/9' });
  assert.equal((await checkFile('https://x.test/v', v)).notMedia, false);
});

test('checkFile sends no cookies: a page must not get credentialed requests out of the extension', async () => {
  let init;
  await checkFile('https://x.test/clip.mp4', async (_url, i) => {
    init = i;
    return { ok: true, status: 206, headers: new Map([['content-type', 'video/mp4'], ['content-range', 'bytes 0-0/10']]) };
  });
  assert.equal(init.credentials, 'omit');
});
