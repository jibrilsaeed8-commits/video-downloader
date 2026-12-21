import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSources } from '../background/sources.js';
import { cap, ctx, notMp3, yt, MPD, vRep, aRep, dashInfo, dashCard } from './helpers/sources-fixture.js';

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
