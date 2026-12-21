import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSources } from '../background/sources.js';
import { cap, ctx, notMp3, qMaster, real } from './helpers/sources-fixture.js';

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
