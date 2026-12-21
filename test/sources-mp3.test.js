import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSources, pickDefault, effectiveFilename } from '../background/sources.js';
import { cap, ctx, yt, MASTER, masterInfo } from './helpers/sources-fixture.js';

// ---- one row per quality; MP3 as the main audio format

const YT_MASTER = 'https://manifest.test/hls_variant/master.m3u8';
const ytMasterInfo = {
  ok: true, kind: 'master', duration: 3146, encrypted: false, live: false, segments: 600,
  variants: [
    { url: 'https://m.test/144-avc-hi', width: 256, height: 144, bandwidth: 290_000, codecs: 'avc1.4d400c,mp4a.40.5', audioUrl: 'https://m.test/a-hi', hasAudio: true },
    { url: 'https://m.test/144-avc-lo', width: 256, height: 144, bandwidth: 180_000, codecs: 'avc1.4d400c,mp4a.40.5', audioUrl: 'https://m.test/a-lo', hasAudio: true },
    { url: 'https://m.test/144-vp9', width: 256, height: 144, bandwidth: 300_000, codecs: 'vp09.00.11.08,mp4a.40.5', audioUrl: 'https://m.test/a-hi', hasAudio: true },
    { url: 'https://m.test/720-avc', width: 1280, height: 720, bandwidth: 2_000_000, codecs: 'avc1.4d401f,mp4a.40.2', audioUrl: 'https://m.test/a-hi', hasAudio: true },
    { url: 'https://m.test/720-avc-60', width: 1280, height: 720, bandwidth: 3_000_000, frameRate: 60, codecs: 'avc1.4d4020,mp4a.40.2', audioUrl: 'https://m.test/a-hi', hasAudio: true },
    { url: 'https://m.test/audio-variant', width: null, height: null, bandwidth: 130_000, codecs: 'mp4a.40.2', audioUrl: null, hasAudio: true },
  ],
  audioOnly: [{ url: 'https://m.test/a-lo', name: 'Default' }, { url: 'https://m.test/a-hi', name: 'Default' }],
};

test('one row per quality: same height collapses to the H.264 variant with the most bandwidth', () => {
  const { sources } = buildSources([cap({ url: YT_MASTER, kind: 'hls' })], ctx({ hls: { [YT_MASTER]: ytMasterInfo } }));
  const av = sources[0].options.filter((o) => o.group === 'av');
  assert.deepEqual(av.map((o) => o.hlsVariantUrl), ['https://m.test/720-avc-60', 'https://m.test/720-avc', 'https://m.test/144-avc-hi']);
  assert.equal(av[0].fps, 60);
});

test('an audio-only variant goes to the audio group; renditions with the same name show once', () => {
  const { sources } = buildSources([cap({ url: YT_MASTER, kind: 'hls' })], ctx({ hls: { [YT_MASTER]: ytMasterInfo } }));
  const audio = sources[0].options.filter((o) => o.group === 'audio' && o.container !== 'MP3');
  assert.deepEqual(audio.map((o) => o.hlsVariantUrl).sort(), ['https://m.test/a-hi', 'https://m.test/audio-variant']);
  assert.equal(audio.filter((o) => o.name === 'Default').length, 1);
});

test('MP3 320/192/128 come first in the audio group, made from the best audio', () => {
  const { sources } = buildSources([cap({ url: YT_MASTER, kind: 'hls' })], ctx({ hls: { [YT_MASTER]: ytMasterInfo } }));
  const audio = sources[0].options.filter((o) => o.group === 'audio');
  const mp3 = audio.slice(0, 3);
  assert.deepEqual(mp3.map((o) => [o.container, o.mp3Kbps]), [['MP3', 320], ['MP3', 192], ['MP3', 128]]);
  // the audio the top-quality variant uses
  assert.ok(mp3.every((o) => o.hlsVariantUrl === 'https://m.test/a-hi' && o.hlsAudioUrl === null));
  assert.equal(mp3[1].sizeBytes, Math.round(192_000 * 3146 / 8));
  assert.equal(mp3[1].sizeIsEstimate, true);
});

test('MP3 from a muxed stream uses a small variant with sound (360p or more)', () => {
  const info = {
    ok: true, kind: 'master', duration: 100, encrypted: false, live: false, segments: 10, audioOnly: [],
    variants: [240, 480, 1080].map((hgt) => ({ url: `https://m.test/${hgt}`, width: hgt * 2, height: hgt, bandwidth: hgt * 1000, audioUrl: null, hasAudio: true })),
  };
  const { sources } = buildSources([cap({ url: MASTER, kind: 'hls' })], ctx({ hls: { [MASTER]: info } }));
  const mp3 = sources[0].options.filter((o) => o.container === 'MP3');
  assert.equal(mp3.length, 3);
  assert.ok(mp3.every((o) => o.hlsVariantUrl === 'https://m.test/480'));
});

test('a plain video file gets MP3 options from its own URL; silent video and MP3 files get none', () => {
  const { sources } = buildSources([cap({ url: 'https://v.test/clip.mp4', contentLength: 9_000_000, duration: 60 })], ctx());
  const mp3 = sources[0].options.filter((o) => o.container === 'MP3');
  assert.deepEqual(mp3.map((o) => o.mp3Kbps), [320, 192, 128]);
  assert.ok(mp3.every((o) => o.url === 'https://v.test/clip.mp4' && !o.hlsVariantUrl));
  assert.equal(sources[0].options.find((o) => o.id === sources[0].defaultOption).container, 'MP4');

  const silent = buildSources([yt({ url: 'https://g/v1', group: 'video', height: 1080 })], ctx()).sources[0];
  assert.equal(silent.options.filter((o) => o.container === 'MP3').length, 0);
  const song = buildSources([cap({ url: 'https://v.test/song.mp3', container: 'MP3', contentLength: 4e6 })], ctx()).sources[0];
  assert.equal(song.options.filter((o) => o.mp3Kbps).length, 0);
});

test('extractor audio formats feed the MP3 options (highest bitrate)', () => {
  const { sources } = buildSources([
    yt({ url: 'https://g/1', group: 'av', height: 360, width: 640, container: 'MP4' }),
    yt({ url: 'https://g/a1', group: 'audio', bitrateKbps: 64, container: 'M4A' }),
    yt({ url: 'https://g/a2', group: 'audio', bitrateKbps: 128, container: 'M4A' }),
  ], ctx());
  const mp3 = sources[0].options.filter((o) => o.container === 'MP3');
  assert.ok(mp3.length === 3 && mp3.every((o) => o.url === 'https://g/a2'));
});

test('pickDefault: for audio-only sources the MP3 at the audio-quality setting wins', () => {
  const o = (id, extra) => ({ id, group: 'audio', ...extra });
  const opts = [o('m320', { container: 'MP3', mp3Kbps: 320, bitrateKbps: 320 }), o('m192', { container: 'MP3', mp3Kbps: 192, bitrateKbps: 192 }), o('orig', { container: 'M4A' })];
  assert.equal(pickDefault(opts, '1080', '192'), 'm192');
  assert.equal(pickDefault(opts, '1080'), 'm320');
});

test('effectiveFilename: MP3 options save as .mp3', () => {
  assert.equal(effectiveFilename({ kind: 'hls', title: 'Album' }, { container: 'MP3', group: 'audio', mp3Kbps: 192 }, 'audio'), 'Album.mp3');
  assert.equal(effectiveFilename({ kind: 'file', title: 'Clip' }, { container: 'MP3', group: 'audio', mp3Kbps: 128 }, 'av'), 'Clip.mp3');
});

// ---- frames for cards with no preview

test('a frame grabbed for a capture becomes the card frame; a site thumbnail stays first', async () => {
  const { sources } = buildSources([cap({ url: 'https://v.test/a.mp4', frame: 'data:image/jpeg;base64,AA' })], ctx());
  assert.equal(sources[0].frame, 'data:image/jpeg;base64,AA');
  assert.equal(sources[0].thumbnail, null);
  const both = buildSources([cap({ url: 'https://v.test/b.mp4', thumbnail: 'https://v.test/p.jpg', frame: 'data:x' })], ctx()).sources[0];
  assert.equal(both.thumbnail, 'https://v.test/p.jpg');
  assert.equal(both.frame, 'data:x');
});

test('frameTarget: a file uses its own URL; HLS uses its smallest video variant', async () => {
  const { frameTarget } = await import('../background/sources.js');
  const file = buildSources([cap({ url: 'https://v.test/clip.mp4', contentLength: 9e6 })], ctx()).sources[0];
  assert.deepEqual(frameTarget(file), { kind: 'file', url: 'https://v.test/clip.mp4', captureUrl: 'https://v.test/clip.mp4' });
  const hlsSrc = buildSources([cap({ url: MASTER, kind: 'hls' })], ctx({ hls: { [MASTER]: masterInfo } })).sources[0];
  assert.deepEqual(frameTarget(hlsSrc), { kind: 'hls', url: 'https://cdn.test/720.m3u8', captureUrl: MASTER });
  assert.equal(frameTarget({ ...hlsSrc, locked: { reason: 'live' } }), null);
  assert.equal(frameTarget({ ...file, options: [] }), null);
});
