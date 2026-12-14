import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSources, cleanTitle, pickDefault, sortSources, isJunk, effectiveFilename,
} from '../background/sources.js';
import { DEFAULT_SETTINGS } from '../background/settings.js';

const S = DEFAULT_SETTINGS;
let n = 0;
function cap(o) {
  return { id: 'c' + (++n), kind: 'progressive', foundAt: 1000 + n, source: 'network', extractor: false, pageUrl: 'https://site.test/watch', ...o };
}
function ctx(o = {}) {
  return { settings: S, hls: {}, mainVideo: null, renames: {}, hidden: new Set(), pageTitle: 'Page', favicon: null, reveal: false, ...o };
}
/** Options the site offers (not the MP3 conversions added to every card with sound). */
const notMp3 = (o) => !o.mp3Kbps;
const yt = (o) => cap({ extractor: true, source: 'youtube', videoId: 'v1', title: 'My Video', duration: 600, pageUrl: 'https://www.youtube.com/watch?v=v1', ...o });

test('groups extractor formats by videoId', () => {
  const { sources } = buildSources([
    yt({ url: 'https://g/1', group: 'av', height: 360, width: 640, container: 'MP4' }),
    yt({ url: 'https://g/2', group: 'video', height: 1080, width: 1920, container: 'MP4' }),
    yt({ url: 'https://g/3', group: 'audio', bitrateKbps: 128, container: 'M4A' }),
  ], ctx());
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.equal(s.kind, 'fmt');
  assert.equal(s.title, 'My Video');
  const own = s.options.filter(notMp3);
  assert.equal(own.length, 3);
  assert.deepEqual(own.map((o) => o.group).sort(), ['audio', 'av', 'video']);
  assert.equal(s.locked, null);
});

test('mixed ciphered and clear', () => {
  const { sources } = buildSources([
    yt({ url: 'https://g/a', group: 'av', height: 360 }),
    yt({ url: 'https://g/b', group: 'audio', bitrateKbps: 128 }),
    yt({ url: 'youtube://ciphered/v1/1', ciphered: true }),
    yt({ url: 'youtube://ciphered/v1/2', ciphered: true }),
    yt({ url: 'youtube://ciphered/v1/3', ciphered: true }),
  ], ctx());
  assert.equal(sources.length, 1);
  assert.equal(sources[0].locked, null);
  assert.equal(sources[0].options.filter(notMp3).length, 2);
});

test('all ciphered → locked', () => {
  const { sources } = buildSources([
    yt({ url: 'youtube://ciphered/v1/1', ciphered: true }),
    yt({ url: 'youtube://ciphered/v1/2', ciphered: true }),
  ], ctx());
  assert.equal(sources.length, 1);
  assert.equal(sources[0].locked.reason, 'ciphered');
  assert.equal(sources[0].options.length, 0);
  assert.equal(sources[0].defaultOption, null);
});

const MASTER = 'https://cdn.test/master.m3u8';
const masterInfo = {
  ok: true, kind: 'master', duration: 100, encrypted: false, live: false, segments: 50,
  variants: [
    { url: 'https://cdn.test/720.m3u8', width: 1280, height: 720, bandwidth: 4_000_000, audioUrl: 'https://cdn.test/aud.m3u8', hasAudio: true },
    { url: 'https://cdn.test/1080.m3u8', width: 1920, height: 1080, bandwidth: 8_000_000, audioUrl: 'https://cdn.test/aud.m3u8', hasAudio: true },
  ],
  audioOnly: [{ url: 'https://cdn.test/aud.m3u8', name: 'en' }],
};

test('master with variants and separate audio', () => {
  const { sources } = buildSources([cap({ url: MASTER, kind: 'hls' })], ctx({ hls: { [MASTER]: masterInfo } }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.equal(s.kind, 'hls');
  const av = s.options.filter((o) => o.group === 'av');
  assert.equal(av.length, 2);
  assert.ok(av.every((o) => o.hlsAudioUrl === 'https://cdn.test/aud.m3u8'));
  assert.equal(s.options.filter((o) => o.group === 'audio' && notMp3(o)).length, 1);
  assert.equal(s.options.find((o) => o.id === s.defaultOption).height, 1080);
});

test('size estimate from bandwidth × duration', () => {
  const { sources } = buildSources([cap({ url: MASTER, kind: 'hls' })], ctx({ hls: { [MASTER]: masterInfo } }));
  const o720 = sources[0].options.find((o) => o.height === 720);
  assert.equal(o720.sizeBytes, 50_000_000);
  assert.equal(o720.sizeIsEstimate, true);
});

test('folds media playlist into later master', () => {
  const media = cap({ url: 'https://cdn.test/720.m3u8', kind: 'hls' });
  const master = cap({ url: MASTER, kind: 'hls' });
  const mediaInfo = { ok: true, kind: 'media', duration: 100, encrypted: false, live: false, segments: 50 };
  const before = buildSources([media], ctx({ hls: { [media.url]: mediaInfo } }));
  assert.equal(before.sources.length, 1);
  const after = buildSources([media, master], ctx({ hls: { [media.url]: mediaInfo, [MASTER]: masterInfo } }));
  assert.equal(after.sources.length, 1);
  assert.equal(after.sources[0].options.filter(notMp3).length, 3);
});

test('encrypted hls locked; live hls not', () => {
  const a = 'https://x.test/enc.m3u8', b = 'https://x.test/live.m3u8';
  const { sources } = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })], ctx({
    hls: {
      [a]: { ok: true, kind: 'media', duration: 300, encrypted: true, live: false, segments: 50 },
      [b]: { ok: true, kind: 'media', duration: 300, encrypted: false, live: true, segments: 5 },
    },
  }));
  const reasons = sources.map((s) => s.locked && s.locked.reason);
  assert.deepEqual(reasons.sort(), ['encrypted-hls', null]); // live HLS is recordable now
});

test('dedups dom and network file', () => {
  const { sources } = buildSources([
    cap({ url: 'https://v.test/clip.mp4?range=0-100', source: 'network', contentLength: 5_000_000 }),
    cap({ url: 'https://v.test/clip.mp4', source: 'dom' }),
  ], ctx());
  assert.equal(sources.length, 1);
  assert.equal(sources[0].kind, 'file');
  assert.equal(sources[0].options[0].sizeBytes, 5_000_000);
});

test('junk filter hides short and tiny, spares extractor and main video', () => {
  const caps = [
    cap({ url: 'https://v.test/short.mp4', duration: 5, contentLength: 9_000_000 }),
    cap({ url: 'https://v.test/tiny.mp4', contentLength: 300_000 }),
    cap({ url: 'https://v.test/main.mp4', duration: 15, contentLength: 9_000_000 }),
    yt({ url: 'https://g/short', group: 'av', height: 360, duration: 15 }),
  ];
  const r = buildSources(caps, ctx({ mainVideo: { src: null, duration: 14 } }));
  assert.equal(r.hiddenCount, 2);
  assert.deepEqual(r.sources.map((s) => s.kind).sort(), ['file', 'fmt']);
  const off = buildSources(caps, ctx({ settings: { ...S, hideJunk: false }, mainVideo: { src: null, duration: 14 } }));
  assert.equal(off.hiddenCount, 0);
  assert.equal(off.sources.length, 4);
});

test('failed probe is junk; unprobed hls is not', () => {
  const a = 'https://x.test/a.m3u8', b = 'https://x.test/b.m3u8';
  const r = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })], ctx({ hls: { [a]: { ok: false } } }));
  assert.equal(r.hiddenCount, 1);
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].probing, true);
});

test('user-hidden sources are excluded and counted; reveal shows junk, never user-hidden ones', () => {
  const caps = [cap({ url: 'https://v.test/a.mp4', contentLength: 9e6 }), cap({ url: 'https://v.test/b.mp4', contentLength: 9e6 })];
  const all = buildSources(caps, ctx());
  const hid = new Set([all.sources[0].id]);
  const r = buildSources(caps, ctx({ hidden: hid }));
  assert.equal(r.sources.length, 1);
  assert.equal(r.hiddenCount, 1);
  const revealed = buildSources(caps, ctx({ hidden: hid, reveal: true }));
  assert.equal(revealed.sources.length, 1, 'a card hidden after "N hidden" was clicked must still go away');
  assert.equal(revealed.hiddenCount, 1);
});

test('source ids are stable across calls', () => {
  const caps = [cap({ url: 'https://v.test/a.mp4', contentLength: 9e6 })];
  assert.equal(buildSources(caps, ctx()).sources[0].id, buildSources(caps, ctx()).sources[0].id);
});

test('cleanTitle', () => {
  assert.equal(cleanTitle('(6354) I Built X - YouTube'), 'I Built X');
  assert.equal(cleanTitle('Clip | Vimeo'), 'Clip');
  assert.equal(cleanTitle('Clip on Vimeo'), 'Clip');
  assert.equal(cleanTitle('日本語のビデオ 🎬'), '日本語のビデオ 🎬');
  assert.equal(cleanTitle('  spaced  '), 'spaced');
});

test('cleanTitle: X / Twitter posts become "author - text", without links', () => {
  assert.equal(cleanTitle('SoulFood66 on X: "DEADLY SHOOTING AT MILWAUKEE (Full footage) https://t.co/AbCdEf1234" / X'),
    'SoulFood66 - DEADLY SHOOTING AT MILWAUKEE (Full footage)');
  assert.equal(cleanTitle('(3) Takeshi Kovacs on X: "Wczoraj, podczas modłów…" / X'), 'Takeshi Kovacs - Wczoraj, podczas modłów…');
  assert.equal(cleanTitle('Someone on Twitter: “Look at this https://t.co/x1”'), 'Someone - Look at this');
  assert.equal(cleanTitle('Name on X: "only a link https://t.co/abc"'), 'Name - only a link');
  assert.equal(cleanTitle('Watch https://example.com/x now'), 'Watch now');
  assert.equal(cleanTitle('Home / X'), 'Home');
  assert.equal(cleanTitle('Tic on X and Y'), 'Tic on X and Y');
});

test('pickDefault', () => {
  const o = (id, group, height, extra = {}) => ({ id, group, height, ...extra });
  assert.equal(pickDefault([o('a', 'av', 360), o('b', 'av', 720), o('c', 'av', 1440)], '1080'), 'b');
  assert.equal(pickDefault([o('a', 'av', 720), o('b', 'av', 1080)], '480'), 'a');
  assert.equal(pickDefault([o('a', 'av', 360), o('b', 'av', 720), o('c', 'av', 1440)], 'highest'), 'c');
  assert.equal(pickDefault([o('a', 'video', 1080), o('b', 'video', 480)], '1080'), 'a');
  assert.equal(pickDefault([o('a', 'video', 2160), o('b', 'av', 360)], 'highest'), 'b');
  assert.equal(pickDefault([], '1080'), null);
});

test('noSound set when only silent video formats exist', () => {
  const { sources } = buildSources([
    yt({ url: 'https://g/v1', group: 'video', height: 1080 }),
    yt({ url: 'https://g/v2', group: 'video', height: 480 }),
  ], ctx());
  assert.equal(sources[0].noSound, true);
  assert.equal(sources[0].options.find((x) => x.id === sources[0].defaultOption).height, 1080);
});

test('sortSources smart, newest, oldest', () => {
  const mk = (id, kind, duration, size, foundAt) => ({
    id, kind, duration, foundAt, defaultOption: 'o', options: [{ id: 'o', sizeBytes: size }],
  });
  const list = [mk('short', 'file', 30, 1e6, 3), mk('long', 'file', 600, 1e6, 1), mk('f', 'fmt', 10, 1, 2), mk('big', 'file', null, 9e9, 4)];
  assert.deepEqual(sortSources(list, 'smart', { duration: 598 }).map((s) => s.id), ['f', 'long', 'short', 'big']);
  assert.deepEqual(sortSources(list, 'newest', null).map((s) => s.id), ['big', 'short', 'f', 'long']);
  assert.deepEqual(sortSources(list, 'oldest', null).map((s) => s.id), ['long', 'f', 'short', 'big']);
});

test('isJunk exemptions', () => {
  assert.equal(isJunk({ kind: 'fmt', duration: 3, options: [] }, null), false);
  assert.equal(isJunk({ kind: 'file', duration: 3, locked: { reason: 'live' }, options: [] }, null), false);
  assert.equal(isJunk({ kind: 'file', duration: 3, options: [{ url: 'u' }] }, { src: 'u' }), false);
  assert.equal(isJunk({ kind: 'file', duration: 3, options: [{ url: 'u' }] }, null), true);
});

test('effectiveFilename', () => {
  const src = { kind: 'file', title: 'Cool Talk', customName: null };
  const opt = { container: 'MP4' };
  assert.equal(effectiveFilename(src, opt, 'av'), 'Cool Talk.mp4');
  assert.equal(effectiveFilename({ ...src, customName: '' }, opt, 'av'), 'Cool Talk.mp4');
  assert.equal(effectiveFilename({ ...src, customName: 'a/b:c' }, opt, 'av'), 'a_b_c.mp4');
  assert.equal(effectiveFilename({ ...src, customName: 'clip.mp4' }, opt, 'av'), 'clip.mp4');
  assert.equal(effectiveFilename(src, opt, 'audio'), 'Cool Talk.m4a');
  assert.equal(effectiveFilename({ kind: 'hls', title: 'S' }, { container: 'TS' }, 'av'), 'S.mp4');
  assert.equal(effectiveFilename({ kind: 'fmt', title: 'W' }, { container: 'WEBM' }, 'av'), 'W.webm');
});

test('effectiveFilename: audio keeps a WEBM container as .webm', async () => {
  const { effectiveFilename } = await import('../background/sources.js');
  const src = { kind: 'fmt', title: 'Song', customName: null };
  assert.equal(effectiveFilename(src, { container: 'WEBM', group: 'audio' }, 'audio'), 'Song.webm');
  assert.equal(effectiveFilename(src, { container: 'M4A', group: 'audio' }, 'audio'), 'Song.m4a');
  assert.equal(effectiveFilename({ kind: 'hls', title: 'S' }, { container: 'MP4' }, 'audio'), 'S.m4a');
});

// Sites that publish one master per quality (one variant each): one card.
const qMaster = (q, h, bw, dur = 840) => ({
  ok: true, kind: 'master', duration: dur, encrypted: false, live: false, segments: 84,
  variants: [{ url: `https://cdn.test/${q}/index.m3u8`, width: Math.round(h * 16 / 9), height: h, bandwidth: bw, audioUrl: null, hasAudio: true }],
  audioOnly: [],
});

test('one-quality masters of the same video merge into one card', () => {
  const urls = ['240', '720', '1080'].map((q) => `https://cdn.test/${q}/master.m3u8`);
  const hls = {
    [urls[0]]: qMaster('240', 240, 1_000_000),
    [urls[1]]: qMaster('720', 720, 4_000_000, 840.4),
    [urls[2]]: qMaster('1080', 1080, 8_000_000, 839.8),
  };
  const caps = urls.map((url) => cap({ url, kind: 'hls' }));
  const { sources } = buildSources(caps, ctx({ hls }));
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [240, 720, 1080]);
  assert.equal(sources[0].options.find((o) => o.id === sources[0].defaultOption).height, 1080);
  assert.equal(sources[0].urls.length, 3);
  // Same id whatever order the probes land in (renames/hidden key on it).
  const again = buildSources(caps, ctx({ hls: { [urls[2]]: hls[urls[2]], [urls[0]]: hls[urls[0]], [urls[1]]: hls[urls[1]] } }));
  assert.equal(again.sources[0].id, sources[0].id);
});

test('hls streams of different lengths stay separate cards', () => {
  const a = 'https://cdn.test/a/master.m3u8';
  const b = 'https://cdn.test/b/master.m3u8';
  const { sources } = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })],
    ctx({ hls: { [a]: qMaster('a', 720, 4_000_000, 840), [b]: qMaster('b', 720, 4_000_000, 300) } }));
  assert.equal(sources.length, 2);
});

test('an unprobed or failed hls is not merged into a probed one', () => {
  const a = 'https://cdn.test/a/master.m3u8';
  const b = 'https://cdn.test/b/master.m3u8';
  const { sources } = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })],
    ctx({ hls: { [a]: qMaster('a', 720, 4_000_000) } }));
  assert.equal(sources.length, 2);
  assert.ok(sources.some((s) => s.probing));
});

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

// --- stream hints (.m3u8 URLs found in page scripts) ---
const hintCap = (url) => cap({ url, kind: 'hls', source: 'script', hint: true });

test('a hint of the same length adds its quality to the stream card', () => {
  const real = 'https://cdn.test/720/master.m3u8', hint = 'https://cdn.test/360/master.m3u8';
  const { sources, hiddenCount } = buildSources([cap({ url: real, kind: 'hls' }), hintCap(hint)],
    ctx({ hls: { [real]: qMaster('720', 720, 2_500_000), [hint]: qMaster('360', 360, 900_000) } }));
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [360, 720]);
  assert.equal(hiddenCount, 0);
});

test('a hint that matches no card, or is unprobed, makes no card — even revealed', () => {
  const real = 'https://cdn.test/720/master.m3u8';
  const other = 'https://cdn.test/ad/master.m3u8', pending = 'https://cdn.test/p/master.m3u8';
  for (const reveal of [false, true]) {
    const { sources, hiddenCount } = buildSources([cap({ url: real, kind: 'hls' }), hintCap(other), hintCap(pending)],
      ctx({ reveal, hls: { [real]: qMaster('720', 720, 2_500_000, 840), [other]: qMaster('ad', 360, 900_000, 30) } }));
    assert.equal(sources.length, 1);
    assert.equal(hiddenCount, 0);
  }
});

test('a hint is never the card others fold into', () => {
  const hint = 'https://cdn.test/1080/master.m3u8', real = 'https://cdn.test/720/master.m3u8';
  const { sources } = buildSources([hintCap(hint), cap({ url: real, kind: 'hls' })],
    ctx({ hls: { [hint]: qMaster('1080', 1080, 5_000_000), [real]: qMaster('720', 720, 2_500_000) } }));
  const alone = buildSources([cap({ url: real, kind: 'hls' })], ctx({ hls: { [real]: qMaster('720', 720, 2_500_000) } }));
  assert.equal(sources.length, 1);
  assert.equal(sources[0].id, alone.sources[0].id); // the real card keeps its identity
  assert.ok(sources[0].urls.includes(real));
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [720, 1080]);
});

test('a real media playlist is not folded away into a hint master', () => {
  const hint = 'https://cdn.test/720/master.m3u8';
  const media = 'https://cdn.test/720/index.m3u8'; // the hint master's variant, loaded by the player
  const { sources } = buildSources([hintCap(hint), cap({ url: media, kind: 'hls' })],
    ctx({ hls: { [hint]: qMaster('720', 720, 2_500_000), [media]: { ok: true, kind: 'media', duration: 840, encrypted: false, live: false, segments: 84 } } }));
  assert.equal(sources.length, 1);
  assert.ok(sources[0].urls.includes(media));
});

test('a hinted media playlist of a hint master adds no extra row', () => {
  const real = 'https://cdn.test/480/master.m3u8';
  const hint = 'https://cdn.test/720/master.m3u8', hintMedia = 'https://cdn.test/720/index.m3u8';
  const { sources } = buildSources([cap({ url: real, kind: 'hls' }), hintCap(hint), hintCap(hintMedia)],
    ctx({ hls: {
      [real]: qMaster('480', 480, 1_500_000), [hint]: qMaster('720', 720, 2_500_000),
      [hintMedia]: { ok: true, kind: 'media', duration: 840, encrypted: false, live: false, segments: 84 },
    } }));
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [480, 720]);
});

test('a hint master labels the real media playlist it shares a URL with; default stays the playing quality', () => {
  const h720 = 'https://cdn.test/720/master.m3u8', h360 = 'https://cdn.test/360/master.m3u8';
  const media = 'https://cdn.test/720/index.m3u8'; // loaded by the player; the 720 master's variant
  const { sources } = buildSources([cap({ url: media, kind: 'hls' }), hintCap(h720), hintCap(h360)],
    ctx({ hls: {
      [media]: { ok: true, kind: 'media', duration: 840, encrypted: false, live: false, segments: 84 },
      [h720]: qMaster('720', 720, 2_500_000), [h360]: qMaster('360', 360, 900_000),
    } }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.deepEqual(s.options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [360, 720]);
  assert.equal(s.options.find((o) => o.id === s.defaultOption).height, 720);
});

// --- DASH cards -------------------------------------------------------------
const MPD = 'https://cdn.test/v/a.mpd';
let repN = 0;
const vRep = (h, o = {}) => ({ key: `0/0/${repN++}`, id: 'v' + h, bandwidth: h * 3000, width: Math.round(h * 16 / 9), height: h,
  frameRate: 25, codecs: 'avc1.64001f', mimeType: 'video/mp4', family: 'mp4', lang: null, role: null, label: null, setIndex: 0, ...o });
const aRep = (set, o = {}) => ({ key: `0/${set}/${repN++}`, id: 'a' + repN, bandwidth: 128000, width: null, height: null,
  frameRate: null, codecs: 'mp4a.40.2', mimeType: 'audio/mp4', family: 'mp4', lang: null, role: null, label: null, setIndex: set, ...o });
const dashInfo = (o) => ({ ok: true, kind: 'dash', duration: 600, live: false, encrypted: false, video: [], audio: [], hosts: ['cdn.test'], ...o });
const dashCard = (info, extra = {}) => buildSources([cap({ url: MPD, kind: 'dash' })], ctx({ hls: { [MPD]: info }, ...extra }));
const real = (s) => s.options.filter(notMp3);

test('DASH: video qualities paired with the audio, an audio row, MP3 rows, default 720', () => {
  const audio = aRep(1);
  const { sources } = dashCard(dashInfo({ video: [vRep(360), vRep(720)], audio: [audio] }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.equal(s.kind, 'dash');
  const av = s.options.filter((o) => o.group === 'av');
  assert.deepEqual(av.map((o) => o.height).sort((a, b) => a - b), [360, 720]);
  assert.ok(av.every((o) => o.dashUrl === MPD && o.dashAudio === audio.key && o.container === 'MP4'));
  const aud = real(s).filter((o) => o.group === 'audio');
  assert.equal(aud.length, 1);
  assert.equal(aud[0].container, 'M4A');
  assert.equal(aud[0].dashVideo, null);
  const mp3 = s.options.filter((o) => o.mp3Kbps);
  assert.equal(mp3.length, 3);
  assert.ok(mp3.every((o) => o.dashUrl === MPD && o.dashAudio === audio.key));
  assert.equal(s.options.find((o) => o.id === s.defaultOption).height, 720);
});

test('DASH: no audio sets means video-only rows and no MP3', () => {
  const s = dashCard(dashInfo({ video: [vRep(360)] })).sources[0];
  assert.deepEqual(s.options.map((o) => o.group), ['video']);
});

test('DASH default audio: Role main, then browser language, then the first set', () => {
  const de = aRep(1, { lang: 'de' }), en = aRep(2, { lang: 'en' });
  const pick = (audio, language) => dashCard(dashInfo({ video: [vRep(720)], audio }), { language })
    .sources[0].options.find((o) => o.group === 'av').dashAudio;
  assert.equal(pick([de, en], 'en-GB'), en.key);
  assert.equal(pick([{ ...de, role: 'main' }, en], 'en-GB'), de.key);
  assert.equal(pick([de, en], 'fr'), de.key);
});

test('DASH: within the default set, the audio matches the video container family', () => {
  const opus = aRep(1, { codecs: 'opus', mimeType: 'audio/webm', family: 'webm', bandwidth: 160000 });
  const aac = aRep(1, { bandwidth: 128000 });
  const vp9 = vRep(1080, { codecs: 'vp9', mimeType: 'video/webm', family: 'webm' });
  const s = dashCard(dashInfo({ video: [vRep(720), vp9], audio: [opus, aac] })).sources[0];
  const at = (h) => s.options.find((o) => o.group === 'av' && o.height === h);
  assert.equal(at(720).dashAudio, aac.key);
  assert.equal(at(720).container, 'MP4');
  assert.equal(at(1080).dashAudio, opus.key);
  assert.equal(at(1080).container, 'WEBM');
});

test('DASH: MP4 video with only Opus audio is MKV; the audio row is WEBM, never M4A', () => {
  const opus = aRep(1, { codecs: 'opus', mimeType: 'audio/webm', family: 'webm' });
  const s = dashCard(dashInfo({ video: [vRep(720)], audio: [opus] })).sources[0];
  assert.equal(s.options.find((o) => o.group === 'av').container, 'MKV');
  const aud = real(s).filter((o) => o.group === 'audio');
  assert.deepEqual(aud.map((o) => o.container), ['WEBM']);
  assert.ok(!real(s).some((o) => o.container === 'M4A' || o.container === 'MP4'));
});

test('DASH: protected, live, unprobed and unreadable manifests', () => {
  const drm = dashCard(dashInfo({ encrypted: true, video: [vRep(720)] }), { reveal: true }).sources[0];
  assert.equal(drm.locked.reason, 'drm');
  assert.equal(drm.locked.hint, 'This stream is protected (DRM) and can\'t be downloaded.');
  assert.equal(buildSources([cap({ url: MPD, kind: 'dash' })], ctx({ reveal: true })).sources[0].probing, true);
  assert.equal(dashCard({ ok: false }, { reveal: true }).sources[0].probeFailed, true);
  const odd = vRep(720, { codecs: 'xyz1', mimeType: 'video/x-odd', family: null });
  assert.equal(dashCard(dashInfo({ video: [odd] }), { reveal: true }).sources[0].probeFailed, true);
});

test('DASH: an extractor capture (Vimeo JSON) makes no card', () => {
  const { sources } = buildSources([cap({ url: MPD, kind: 'dash', extractor: true, source: 'vimeo', videoId: '1' })], ctx({ reveal: true }));
  assert.equal(sources.length, 0);
});

test('DASH: an E-AC-3-only audio set saves as Matroska audio, never M4A', () => {
  const eac3 = aRep(1, { codecs: 'ec-3' });
  const s = dashCard(dashInfo({ video: [vRep(720)], audio: [eac3] })).sources[0];
  assert.equal(s.options.find((o) => o.group === 'av').container, 'MP4'); // video + E-AC-3 in MP4 is fine
  const aud = real(s).filter((o) => o.group === 'audio');
  assert.deepEqual(aud.map((o) => o.container), ['MKV']);
  assert.equal(effectiveFilename(s, aud[0], 'audio'), 'Page.mka');
});

test('frameTarget: DASH uses its smallest video quality', async () => {
  const { frameTarget } = await import('../background/sources.js');
  const small = vRep(360);
  const { sources } = dashCard(dashInfo({ video: [vRep(720), small], audio: [aRep(1)] }));
  assert.deepEqual(frameTarget(sources[0]), { kind: 'dash', url: MPD, key: small.key, captureUrl: MPD });
  const audioOnly = dashCard(dashInfo({ video: [], audio: [aRep(1)] })).sources[0];
  assert.equal(frameTarget(audioOnly), null);
});

test('dubbed audio tracks are offered as one MP3 192 kbps row each (no M4A row)', () => {
  const info = { ...masterInfo, audioOnly: [
    { url: 'https://cdn.test/aud.m3u8', name: 'en' },
    { url: 'https://cdn.test/de.m3u8', name: 'Deutsch (Deutschland) - dubbed-auto' },
    { url: 'https://cdn.test/es.m3u8', name: 'es-US - dubbed-auto' },
    { url: 'https://cdn.test/x.m3u8', name: null },
  ] };
  const s = buildSources([cap({ url: MASTER, kind: 'hls' })], ctx({ hls: { [MASTER]: info } })).sources[0];
  const rows = s.options.filter((o) => o.group === 'audio')
    .map((o) => (o.mp3Kbps ? 'MP3 ' + o.mp3Kbps : o.container) + (o.name ? ' ' + o.name : ''));
  assert.deepEqual(rows, [
    'MP3 320', 'MP3 192', 'MP3 128',
    'M4A en',
    'M4A',
    'MP3 192 Deutsch (Deutschland) - dubbed-auto',
    'MP3 192 es-US - dubbed-auto',
  ]);
  const de = s.options.find((o) => o.mp3Kbps && o.name && o.name.startsWith('Deutsch'));
  assert.equal(de.hlsVariantUrl, 'https://cdn.test/de.m3u8');
  assert.equal(de.container, 'MP3');
  assert.equal(effectiveFilename(s, de).endsWith('.mp3'), true);
  const ids = s.options.map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length, 'option ids are unique');
});

// ---- live streams -----------------------------------------------------------
const LIVE_MASTER = 'https://live.test/master.m3u8';
const liveMasterInfo = (o = {}) => ({
  ok: true, kind: 'master', duration: 12, encrypted: false, live: true, segments: 3,
  variants: [
    { url: 'https://live.test/720.m3u8', height: 720, width: 1280, bandwidth: 3_000_000, hasAudio: true, codecs: 'avc1.4d401f,mp4a.40.2' },
    { url: 'https://live.test/360.m3u8', height: 360, width: 640, bandwidth: 900_000, hasAudio: true, audioUrl: 'https://live.test/aud.m3u8' },
  ],
  audioOnly: [{ url: 'https://live.test/aud.m3u8', name: 'English' }],
  ...o,
});

test('live media playlist: unlocked, live, its video row plus MP3 rows, no duration', () => {
  const u = 'https://live.test/index.m3u8';
  const { sources } = buildSources([cap({ url: u, kind: 'hls', duration: 12 })], ctx({
    hls: { [u]: { ok: true, kind: 'media', duration: 12, encrypted: false, live: true, segments: 3 } },
  }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.equal(s.locked, null);
  assert.equal(s.live, true);
  assert.equal(s.duration, null);
  assert.deepEqual(s.options.map((o) => o.container), ['MP4', 'MP3', 'MP3', 'MP3']);
  assert.ok(s.options.every((o) => o.live === true && o.sizeBytes == null));
  assert.equal(s.defaultOption, s.options[0].id);
});

test('live master: video qualities, the audio track as M4A and MP3 rows, all live', () => {
  const { sources } = buildSources([cap({ url: LIVE_MASTER, kind: 'hls' })], ctx({ hls: { [LIVE_MASTER]: liveMasterInfo() } }));
  const s = sources[0];
  assert.equal(s.live, true);
  assert.deepEqual(s.options.filter((o) => o.height).map((o) => o.height).sort((a, b) => a - b), [360, 720]);
  const audio = s.options.filter((o) => o.group === 'audio');
  assert.deepEqual(audio.map((o) => o.container).sort(), ['M4A', 'MP3', 'MP3', 'MP3']);
  assert.ok(audio.every((o) => o.hlsVariantUrl === 'https://live.test/aud.m3u8'));
  assert.ok(s.options.every((o) => o.live === true && o.sizeBytes == null));
  assert.equal(s.options.find((o) => o.id === s.defaultOption).height, 720);
});

test('non-live cards say live: false', () => {
  const { sources } = buildSources([cap({ url: 'https://v.test/a.mp4', contentLength: 5_000_000 })], ctx());
  assert.equal(sources[0].live, false);
});

test('two live streams with the same window length stay two cards; a short window is not junk', () => {
  const a = 'https://live.test/a.m3u8', b = 'https://live.test/b.m3u8';
  const info = { ok: true, kind: 'media', duration: 10, encrypted: false, live: true, segments: 5 };
  const { sources, hiddenCount } = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })],
    ctx({ hls: { [a]: info, [b]: info } }));
  assert.equal(sources.length, 2);
  assert.equal(hiddenCount, 0);
});

test('youtube live: the fmt card is live-only with the HLS qualities', () => {
  const { sources } = buildSources([
    yt({ url: 'https://g/prog', group: 'av', height: 360, container: 'MP4' }),
    yt({ url: LIVE_MASTER, kind: 'hls' }),
  ], ctx({ hls: { [LIVE_MASTER]: liveMasterInfo() } }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  assert.equal(s.kind, 'fmt');
  assert.equal(s.live, true);
  assert.equal(s.locked, null);
  assert.equal(s.duration, null);
  assert.ok(s.options.length > 0);
  assert.ok(s.options.every((o) => o.live === true && o.hlsVariantUrl));
});

// Twitch: every fetch of the master playlist returns fresh signed variant URLs,
// and the player re-fetches it (ads, reconnects) with a new query each time.
const twitchMaster = (q) => `https://usher.tv.test/api/channel/hls/chan.m3u8?p=${q}&sig=s${q}`;
const twitchInfo = (q) => liveMasterInfo({
  variants: [
    { url: `https://weaver.tv.test/v1/playlist/${q}-1080.m3u8`, height: 1080, width: 1920, frameRate: 60, bandwidth: 6_000_000, hasAudio: true, codecs: 'avc1.64002A,mp4a.40.2' },
    { url: `https://weaver.tv.test/v1/playlist/${q}-720.m3u8`, height: 720, width: 1280, frameRate: 60, bandwidth: 3_000_000, hasAudio: true, codecs: 'avc1.4D401F,mp4a.40.2' },
    { url: `https://weaver.tv.test/v1/playlist/${q}-audio.m3u8`, bandwidth: 160_000, codecs: 'mp4a.40.2' },
  ],
  audioOnly: [],
});
const liveMedia = { ok: true, kind: 'media', duration: 12, encrypted: false, live: true, segments: 6 };

test('twitch live: re-fetched masters and the player\'s own playlists make one card', () => {
  const caps = [
    cap({ url: twitchMaster(1), kind: 'hls', foundAt: 1 }),
    cap({ url: 'https://weaver.tv.test/v1/playlist/player-a.m3u8', kind: 'hls', foundAt: 2 }),
    cap({ url: twitchMaster(2), kind: 'hls', foundAt: 3 }),
    cap({ url: 'https://weaver.tv.test/v1/playlist/player-b.m3u8', kind: 'hls', foundAt: 4 }),
    cap({ url: twitchMaster(3), kind: 'hls', foundAt: 5 }),
  ];
  const hls = {
    [twitchMaster(1)]: twitchInfo(1), [twitchMaster(2)]: twitchInfo(2), [twitchMaster(3)]: twitchInfo(3),
    'https://weaver.tv.test/v1/playlist/player-a.m3u8': liveMedia,
    'https://weaver.tv.test/v1/playlist/player-b.m3u8': liveMedia,
  };
  const { sources } = buildSources(caps, ctx({ hls }));
  assert.equal(sources.length, 1);
  const s = sources[0];
  // The card keeps the first master's identity, so a rename or a recording stays on it.
  assert.equal(s.id, buildSources([caps[0]], ctx({ hls })).sources[0].id);
  // Its qualities are the newest master's: older signed URLs may have expired.
  assert.deepEqual(s.options.filter((o) => o.height).map((o) => o.height), [1080, 720]);
  assert.ok(s.options.every((o) => o.hlsVariantUrl.includes('/3-')));
});

test('live: a bare playlist with no master in the tab keeps its card', () => {
  const u = 'https://weaver.tv.test/v1/playlist/only.m3u8';
  const { sources } = buildSources([cap({ url: u, kind: 'hls' })], ctx({ hls: { [u]: liveMedia } }));
  assert.equal(sources.length, 1);
});

test('live masters of two different channels stay two cards', () => {
  const a = 'https://usher.tv.test/api/channel/hls/one.m3u8?p=1';
  const b = 'https://usher.tv.test/api/channel/hls/two.m3u8?p=1';
  const { sources } = buildSources([cap({ url: a, kind: 'hls' }), cap({ url: b, kind: 'hls' })],
    ctx({ hls: { [a]: twitchInfo('a'), [b]: twitchInfo('b') } }));
  assert.equal(sources.length, 2);
});

test('live audio-only stream (radio) records as M4A or MP3', () => {
  const u = 'https://live.test/radio.m3u8';
  const { sources } = buildSources([cap({ url: u, kind: 'hls' })], ctx({ hls: { [u]: liveMasterInfo({
    variants: [{ url: 'https://live.test/r.m3u8', bandwidth: 128_000, codecs: 'mp4a.40.2' }], audioOnly: [],
  }) } }));
  const s = sources[0];
  assert.equal(s.locked, null);
  assert.deepEqual(s.options.map((o) => o.container).sort(), ['M4A', 'MP3', 'MP3', 'MP3']);
  assert.ok(s.options.every((o) => o.live && o.hlsVariantUrl === 'https://live.test/r.m3u8'));
});

test('live DASH records: live rows from the manifest, MP3 too', () => {
  const s = dashCard(dashInfo({ live: true, duration: null, video: [vRep(360), vRep(720)], audio: [aRep(1)] })).sources[0];
  assert.equal(s.locked, null);
  assert.equal(s.live, true);
  assert.equal(s.duration, null);
  assert.ok(s.options.length > 0);
  assert.ok(s.options.every((o) => o.live === true && o.dashUrl === MPD && o.sizeBytes == null));
  assert.equal(s.options.filter((o) => o.mp3Kbps).length, 3);
  assert.equal(s.options.find((o) => o.id === s.defaultOption).height, 720);
});

test('a live DASH manifest with no usable quality is unreadable; encrypted live HLS stays encrypted', () => {
  const d = 'https://live.test/m.mpd', e = 'https://live.test/enc.m3u8';
  const { sources } = buildSources([cap({ url: d, kind: 'dash' }), cap({ url: e, kind: 'hls' })], ctx({ hls: {
    [d]: { ok: true, kind: 'dash', live: true, encrypted: false, duration: null, video: [vRep(720, { codecs: 'xyz1', mimeType: 'video/x-odd', family: null })], audio: [], hosts: [] },
    [e]: { ok: true, kind: 'media', duration: 10, encrypted: true, live: true, segments: 5 },
  } }));
  const byKind = Object.fromEntries(sources.map((s) => [s.kind, s.locked]));
  assert.equal(byKind.dash, null);
  assert.equal(sources.find((x) => x.kind === 'dash').probeFailed, true);
  assert.equal(byKind.hls.reason, 'encrypted-hls');
});

test('a live master with a 2 s window is not hidden as junk, and its rows carry no size', () => {
  const { sources, hiddenCount } = buildSources([cap({ url: LIVE_MASTER, kind: 'hls' })],
    ctx({ hls: { [LIVE_MASTER]: liveMasterInfo({ duration: 2 }) } }));
  assert.equal(hiddenCount, 0);
  assert.equal(sources.length, 1);
  assert.ok(sources[0].options.every((o) => o.sizeBytes == null));
});

test('one-quality fMP4 playlist: the option takes the size from the probe, and no MP3 without sound', () => {
  const hd = cap({ url: 'https://api.test/hd.m3u8', kind: 'hls' });
  const info = { ok: true, kind: 'media', duration: 25, encrypted: false, live: false, segments: 7,
    width: 1080, height: 1920, hasAudio: false, bytes: 12825845 };
  const { sources } = buildSources([hd], ctx({ hls: { [hd.url]: info } }));
  const opts = sources[0].options;
  assert.equal(opts.filter((o) => o.mp3Kbps).length, 0, 'no MP3 rows for a stream with no audio track');
  assert.equal(opts.length, 1);
  assert.deepEqual([opts[0].group, opts[0].width, opts[0].height, opts[0].sizeBytes, opts[0].sizeIsEstimate],
    ['video', 1080, 1920, 12825845, false]);
});

test('one-quality playlist with sound, or not probed for tracks: video + audio as before', () => {
  const a = cap({ url: 'https://api.test/a.m3u8', kind: 'hls' });
  const withSound = { ok: true, kind: 'media', duration: 60, encrypted: false, live: false, segments: 30, width: 640, height: 360, hasAudio: true };
  const opt = buildSources([a], ctx({ hls: { [a.url]: withSound } })).sources[0].options.find(notMp3);
  assert.deepEqual([opt.group, opt.height, opt.sizeBytes], ['av', 360, null]);
  const ts = { ok: true, kind: 'media', duration: 60, encrypted: false, live: false, segments: 30 };
  const plain = buildSources([a], ctx({ hls: { [a.url]: ts } })).sources[0].options;
  assert.equal(plain.find(notMp3).group, 'av');
  assert.ok(plain.some((o) => o.mp3Kbps), 'unknown tracks keep the MP3 rows');
});
