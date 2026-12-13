import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMedia, isSegmentUrl, isExtractorOwned, dedupKey, resolveKind, upgradedKind,
} from '../background/media-utils.js';

test('classifyMedia by content type and extension', () => {
  assert.equal(classifyMedia('https://x.com/a', 'video/mp4'), 'progressive');
  assert.equal(classifyMedia('https://x.com/a.webm?x=1', null), 'progressive');
  assert.equal(classifyMedia('https://x.com/a', 'application/vnd.apple.mpegurl'), 'hls');
  assert.equal(classifyMedia('https://x.com/a.m3u8?token=1', null), 'hls');
  assert.equal(classifyMedia('https://x.com/a.mpd', null), 'dash');
  assert.equal(classifyMedia('https://x.com/a.html', 'text/html'), null);
});

test('classifyMedia: playlist type beats a misleading .mp4 path', () => {
  assert.equal(classifyMedia('https://x.com/stream.mp4', 'application/x-mpegurl'), 'hls');
});

test('isSegmentUrl / isExtractorOwned', () => {
  assert.equal(isSegmentUrl('https://x.com/seg_001.ts?sig=1'), true);
  assert.equal(isSegmentUrl('https://x.com/chunk.m4s'), true);
  assert.equal(isSegmentUrl('https://x.com/movie.mp4'), false);
  assert.equal(isExtractorOwned('https://rr3---sn-abc.googlevideo.com/videoplayback?itag=22'), true);
  assert.equal(isExtractorOwned('https://example.com/videoplayback'), false);
});

test('dedupKey strips range/counter params and fragment, keeps the rest', () => {
  const a = dedupKey('https://cdn.x.com/v.mp4?id=7&range=0-1000&rn=1#t=5');
  const b = dedupKey('https://cdn.x.com/v.mp4?id=7&range=1001-2000&rn=2');
  assert.equal(a, b);
  assert.equal(a, 'https://cdn.x.com/v.mp4?id=7');
  assert.notEqual(dedupKey('https://cdn.x.com/v.mp4?id=7'), dedupKey('https://cdn.x.com/v.mp4?id=8'));
  assert.equal(dedupKey('not a url'), 'not a url');
});

test('resolveKind reclassifies DOM "progressive" playlists, keeps explicit kinds', () => {
  assert.equal(resolveKind({ url: 'https://x.com/live.m3u8', kind: 'progressive' }), 'hls');
  assert.equal(resolveKind({ url: 'https://x.com/a.mpd' }), 'dash');
  assert.equal(resolveKind({ url: 'https://x.com/unknown' }), 'progressive');
  assert.equal(resolveKind({ url: 'youtube://ciphered/x/1', kind: 'ciphered' }), 'ciphered');
});

test('upgradedKind only upgrades progressive → specific', () => {
  assert.equal(upgradedKind({ kind: 'progressive' }, { kind: 'hls' }), 'hls');
  assert.equal(upgradedKind({ kind: 'hls' }, { kind: 'progressive' }), null);
  assert.equal(upgradedKind({ kind: 'hls' }, { kind: 'hls' }), null);
});

test('ignoredCapture: page-scan googlevideo clips are dropped, extractor ones kept', async () => {
  const { ignoredCapture } = await import('../background/media-utils.js');
  const clip = 'https://rr2---sn-aj5goc-5x.googlevideo.com/videoplayback?itag=18&dur=30.534&mime=video%2Fmp4';
  assert.equal(ignoredCapture({ url: clip, extractor: false }), true);
  assert.equal(ignoredCapture({ url: clip }), true);
  assert.equal(ignoredCapture({ url: clip, extractor: true }), false);
  assert.equal(ignoredCapture({ url: 'https://cdn.test/clip.mp4' }), false);
});

test('DASH pieces: a file capture matching a probed manifest of the tab is a piece', async () => {
  const { tabDashPieces, isDashPieceCapture } = await import('../background/media-utils.js');
  const pieces = { exact: ['https://cdn.test/v/init.mp4'], patterns: [{ path: '^https://cdn\\.test/v/seg_\\d+\\.m4v$', query: [] }] };
  const info = { 'https://cdn.test/v/a.mpd': { ok: true, kind: 'dash', pieces }, 'https://cdn.test/v/b.mpd': { ok: false } };
  const entries = [
    { url: 'https://cdn.test/v/a.mpd', kind: 'dash' },
    { url: 'https://cdn.test/v/b.mpd', kind: 'dash' },
    { url: 'https://cdn.test/v/seg_3.m4v', kind: 'progressive' },
  ];
  const list = tabDashPieces(entries, (u) => info[u]);
  assert.deepEqual(list, [pieces]);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/seg_3.m4v?x=1', kind: 'progressive' }, list), true);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/init.mp4', kind: 'progressive' }, list), true);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/movie.mp4', kind: 'progressive' }, list), false);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/seg_3.m4v', kind: 'progressive', extractor: true }, list), false);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/seg_3.m4v', kind: 'hls' }, list), false);
  assert.equal(isDashPieceCapture({ url: 'https://cdn.test/v/seg_3.m4v', kind: 'progressive' }, []), false);
});

test('ignoredCapture: page-scan audio files (UI sounds) are dropped like on the network side', async () => {
  const { ignoredCapture } = await import('../background/media-utils.js');
  for (const url of [
    'https://www.youtube.com/s/search/audio/open.mp3',
    'https://www.youtube.com/s/search/audio/no_input.mp3?v=2',
    'https://site.test/ui/click.WAV', 'https://site.test/a.ogg', 'https://site.test/a.m4a#t=1',
    'https://site.test/a.opus', 'https://site.test/a.flac', 'https://site.test/a.weba',
  ]) assert.equal(ignoredCapture({ url, kind: 'progressive', extractor: false }), true, url);
  for (const url of ['https://site.test/clip.mp4', 'https://site.test/video?id=1', 'https://site.test/mp3/clip.webm']) {
    assert.equal(ignoredCapture({ url, kind: 'progressive', extractor: false }), false, url);
  }
  assert.equal(ignoredCapture({ url: 'https://site.test/a.mp3', kind: 'progressive', extractor: true }), false);
});

test('reachesPrivate: a public page can\'t point the extension at the local network', async () => {
  const { reachesPrivate } = await import('../background/media-utils.js');
  const pub = 'https://site.test/watch';
  for (const url of ['http://localhost/a.mp4', 'http://127.0.0.1:8080/a.mp4', 'http://10.0.0.5/a.mp4',
    'http://172.16.4.1/a.mp4', 'http://172.31.255.1/a.mp4', 'http://192.168.1.1/admin', 'http://169.254.169.254/latest',
    'http://100.64.0.1/a.mp4', 'http://0.0.0.0/a.mp4', 'http://nas.local/a.mp4', 'http://[::1]/a.mp4',
    'http://[fd00::1]/a.mp4', 'http://[fe80::1]/a.mp4', 'http://[::ffff:192.168.1.1]/a.mp4', 'http://dev.localhost/a.mp4']) {
    assert.equal(reachesPrivate({ url, pageUrl: pub }), true, url);
  }
  for (const url of ['https://cdn.test/a.mp4', 'http://172.32.0.1/a.mp4', 'http://8.8.8.8/a.mp4', 'https://localhost.example.com/a.mp4']) {
    assert.equal(reachesPrivate({ url, pageUrl: pub }), false, url);
  }
  // A page on the local network (a home media server) keeps its own videos.
  assert.equal(reachesPrivate({ url: 'http://192.168.1.20/v.mp4', pageUrl: 'http://192.168.1.20/' }), false);
  assert.equal(reachesPrivate({ url: 'http://127.0.0.1:8765/v.mp4', pageUrl: 'http://127.0.0.1:8765/index.html' }), false);
  // Page unknown: treat it as public.
  assert.equal(reachesPrivate({ url: 'http://192.168.1.1/a.mp4', pageUrl: null }), true);
});
