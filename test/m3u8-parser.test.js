import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U8 } from '../offscreen/m3u8-parser.js';

const BASE = 'https://cdn.example.com/v/master.m3u8';

test('master: variants sorted by bandwidth, URLs resolved, names built', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    '360/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
    'https://other.example.com/1080.m3u8',
  ].join('\n'), BASE);
  assert.equal(r.kind, 'master');
  assert.equal(r.variants.length, 2);
  assert.equal(r.variants[0].url, 'https://other.example.com/1080.m3u8');
  assert.equal(r.variants[0].name, '1080p · 5.0 Mbps');
  assert.equal(r.variants[1].url, 'https://cdn.example.com/v/360/index.m3u8');
  assert.equal(r.variants[1].codecs, 'avc1.4d401e,mp4a.40.2');
  assert.equal(r.variants[1].audioUrl, null);
});

test('master: separate audio rendition attached via AUDIO group (DEFAULT wins)', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="fr",LANGUAGE="fr",URI="audio/fr.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",DEFAULT=YES,URI="audio/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,AUDIO="aud"',
    'video/720.m3u8',
  ].join('\n'), BASE);
  assert.equal(r.variants[0].audioUrl, 'https://cdn.example.com/v/audio/en.m3u8');
  assert.equal('audioGroup' in r.variants[0], false);
});

test('master: audio group without URI means audio is muxed in → no audioUrl', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="main",DEFAULT=YES',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,AUDIO="aud"',
    'v.m3u8',
  ].join('\n'), BASE);
  assert.equal(r.variants[0].audioUrl, null);
});

test('media: segments, durations, byte ranges (explicit + implicit offset)', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:6.0,',
    '#EXT-X-BYTERANGE:1000@0',
    'all.ts',
    '#EXTINF:4.5,',
    '#EXT-X-BYTERANGE:500',
    'all.ts',
    '#EXT-X-ENDLIST',
  ].join('\n'), BASE);
  assert.equal(r.kind, 'media');
  assert.equal(r.targetDuration, 6);
  assert.equal(r.totalDuration, 10.5);
  assert.equal(r.encrypted, false);
  assert.deepEqual(r.segments[0].byteRange, { offset: 0, length: 1000 });
  assert.deepEqual(r.segments[1].byteRange, { offset: 1000, length: 500 });
  assert.equal(r.segments[1].url, 'https://cdn.example.com/v/all.ts');
});

test('media: EXT-X-MAP init segment first, with BYTERANGE, repeats skipped', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
    '#EXTINF:4,',
    'seg1.m4s',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
    '#EXTINF:4,',
    'seg2.m4s',
  ].join('\n'), BASE);
  assert.equal(r.segments.length, 3);
  assert.equal(r.segments[0].init, true);
  assert.deepEqual(r.segments[0].byteRange, { offset: 0, length: 720 });
  assert.equal(r.segments[2].url, 'https://cdn.example.com/v/seg2.m4s');
});

test('media: AES-128 key marks playlist encrypted; METHOD=NONE does not', () => {
  const enc = parseM3U8('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts', BASE);
  assert.equal(enc.encrypted, true);
  const none = parseM3U8('#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:4,\na.ts', BASE);
  assert.equal(none.encrypted, false);
});

test('CRLF line endings parse the same', () => {
  const r = parseM3U8('#EXTM3U\r\n#EXTINF:2,\r\na.ts\r\n', BASE);
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0].url, 'https://cdn.example.com/v/a.ts');
});

test('media: live when #EXT-X-ENDLIST is missing', () => {
  assert.equal(parseM3U8('#EXTM3U\n#EXTINF:4,\na.ts', BASE).live, true);
  assert.equal(parseM3U8('#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', BASE).live, false);
});

test('master: audioOnly lists audio renditions with URIs', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",DEFAULT=YES,URI="en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Muxed"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="a"',
    'v.m3u8',
  ].join('\n'), BASE);
  assert.deepEqual(r.audioOnly, [{ url: 'https://cdn.example.com/v/en.m3u8', name: 'English' }]);
});

test('master: variant width/height/hasAudio', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000,RESOLUTION=1280x720,CODECS="avc1.4d401f"',
    'silent.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000,RESOLUTION=640x360,CODECS="avc1.4d401f,mp4a.40.2"',
    'muxed.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000',
    'nocodecs.m3u8',
  ].join('\n'), BASE);
  const by = Object.fromEntries(r.variants.map((v) => [v.url.split('/').pop(), v]));
  assert.equal(by['silent.m3u8'].hasAudio, false);
  assert.equal(by['silent.m3u8'].width, 1280);
  assert.equal(by['silent.m3u8'].height, 720);
  assert.equal(by['muxed.m3u8'].hasAudio, true);
  assert.equal(by['nocodecs.m3u8'].hasAudio, true);
});

test('master: FRAME-RATE kept as frameRate', () => {
  const r = parseM3U8([
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720,FRAME-RATE=59.940',
    'a.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1280x720',
    'b.m3u8',
  ].join('\n'), 'https://h.test/m.m3u8');
  assert.equal(r.variants[0].frameRate, 59.94);
  assert.equal(r.variants[1].frameRate, null);
});

test('media segments carry seq from EXT-X-MEDIA-SEQUENCE; init segments do not', () => {
  const r = parseM3U8([
    '#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:100',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:4,', 'a.m4s', '#EXTINF:4,', 'b.m4s', '#EXTINF:4,', 'c.m4s',
  ].join('\n'), BASE);
  assert.equal(r.segments[0].init, true);
  assert.equal(r.segments[0].seq, undefined);
  assert.deepEqual(r.segments.filter((s) => !s.init).map((s) => s.seq), [100, 101, 102]);
});

test('media sequence defaults to 0', () => {
  const r = parseM3U8(['#EXTM3U', '#EXTINF:4,', 'a.ts', '#EXTINF:4,', 'b.ts', '#EXTINF:4,', 'c.ts'].join('\n'), BASE);
  assert.deepEqual(r.segments.map((s) => s.seq), [0, 1, 2]);
});
