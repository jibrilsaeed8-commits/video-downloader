import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSubtitles } from '../background/subtitles.js';
import { mergeVtt } from '../background/subtitle-convert.js';
import { buildSources } from '../background/sources.js';
import { ctx, yt, cap } from './helpers/sources-fixture.js';

const seg = (map, ...cues) => `WEBVTT\n${map ? `X-TIMESTAMP-MAP=${map}\n` : ''}\n${cues.join('\n\n')}\n`;

test('pieces join into one file; a cue repeated at a boundary appears once', () => {
  const out = mergeVtt([
    seg(null, '00:00:01.000 --> 00:00:02.000\nHello', '00:00:05.000 --> 00:00:07.000 line:0\nAcross'),
    seg(null, '00:00:05.000 --> 00:00:07.000 line:0\nAcross', '00:00:08.000 --> 00:00:09.000\nBye'),
  ]);
  assert.equal(out, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n00:00:05.000 --> 00:00:07.000 line:0\nAcross\n\n00:00:08.000 --> 00:00:09.000\nBye\n');
});

test('timestamp maps shift later pieces against the first; short times are read', () => {
  const out = mergeVtt([
    seg('MPEGTS:900000,LOCAL:00:00:00.000', '00:01.000 --> 00:02.000\nOne'),
    seg('LOCAL:00:00:00.000,MPEGTS:1440000', '00:01.000 --> 00:02.000\nTwo'),
  ]);
  assert.match(out, /00:00:01\.000 --> 00:00:02\.000\nOne/);
  assert.match(out, /00:00:07\.000 --> 00:00:08\.000\nTwo/);
});

test('style blocks are kept once, notes and cue numbers are not needed', () => {
  const piece = 'WEBVTT\n\nSTYLE\n::cue { color: red }\n\nNOTE hi\n\n7\n00:00:01.000 --> 00:00:02.000\nA\n';
  assert.equal(mergeVtt([piece, piece]), 'WEBVTT\n\nSTYLE\n::cue { color: red }\n\n7\n00:00:01.000 --> 00:00:02.000\nA\n');
});

test('a piece that is not WebVTT is refused', () => {
  assert.throws(() => mergeVtt(['\u0000\u0000ftypmp42']), /format/);
});

function setup(files, track) {
  const saved = [];
  const asked = [];
  const subtitles = createSubtitles({
    fetchImpl: async (url) => (url in files
      ? { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(files[url]).buffer }
      : { ok: false, status: 404 }),
    getTabState: async () => ({ sources: [{ id: 's', kind: 'hls', title: 'My film', customName: null, pageUrl: 'https://page.test/', subtitles: [track] }] }),
    getSettings: async () => ({ folder: 'Videos' }),
    referers: { ensure: async (url) => asked.push(url) },
    download: async (o) => { saved.push(o); return 1; },
    toUrl: (text) => 'blob:' + text,
  });
  return { subtitles, saved, asked };
}

test('an HLS track is fetched piece by piece and saved beside the video name', async () => {
  const { subtitles, saved, asked } = setup({
    'https://c.test/s/en.m3u8': '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\na.vtt\n#EXTINF:5,\nb.vtt\n#EXT-X-ENDLIST',
    'https://c.test/s/a.vtt': seg(null, '00:00:01.000 --> 00:00:02.000\nA'),
    'https://c.test/s/b.vtt': seg(null, '00:00:06.000 --> 00:00:07.000\nB'),
  }, { id: 't', url: 'https://c.test/s/en.m3u8', lang: 'en', format: 'hls' });
  await subtitles.save({ tabId: 1, sourceId: 's', subtitleId: 't' });
  assert.equal(saved[0].filename, 'Videos/My film.en.vtt');
  assert.match(saved[0].url, /^blob:WEBVTT[\s\S]*A[\s\S]*B/);
  assert.equal(asked.length, 1);
});

test('a single file keeps its own format; a missing one fails', async () => {
  const track = { id: 't', url: 'https://c.test/fr.ttml', lang: 'fr', format: 'ttml' };
  const { subtitles, saved } = setup({ 'https://c.test/fr.ttml': '<tt/>' }, track);
  await subtitles.save({ tabId: 1, sourceId: 's', subtitleId: 't' });
  assert.deepEqual([saved[0].filename, saved[0].url], ['Videos/My film.fr.ttml', 'blob:<tt/>']);
  const missing = setup({}, track);
  await assert.rejects(missing.subtitles.save({ tabId: 1, sourceId: 's', subtitleId: 't' }), /404/);
  assert.equal(missing.saved.length, 0);
});

test('a card lists the manifest\'s tracks; DASH tracks in pieces are left out', () => {
  const hlsInfo = { 'https://c.test/m.m3u8': { ok: true, kind: 'master', variants: [{ url: 'https://c.test/v.m3u8', bandwidth: 1, name: 'x', hasAudio: true }], audioOnly: [], segments: 3,
    subtitles: [{ url: 'https://c.test/en.m3u8', lang: 'en', name: 'English', isDefault: true, forced: false }] } };
  const [s] = buildSources([cap({ url: 'https://c.test/m.m3u8', kind: 'hls' })], ctx({ hls: hlsInfo })).sources;
  assert.deepEqual(s.subtitles.map((t) => [t.name, t.lang, t.format, typeof t.id]), [['English', 'en', 'hls', 'string']]);
  const dash = { 'https://c.test/a.mpd': { ok: true, kind: 'dash', video: [], audio: [{ key: '0/0/0', bandwidth: 1, mimeType: 'audio/mp4', family: 'mp4', codecs: 'mp4a' }], pieces: [],
    subtitles: [{ url: 'https://c.test/en.vtt', lang: 'en', name: 'en', mimeType: 'text/vtt' }, { url: null, lang: 'de', name: 'de' }] } };
  const [d] = buildSources([cap({ url: 'https://c.test/a.mpd', kind: 'dash' })], ctx({ hls: dash })).sources;
  assert.deepEqual(d.subtitles.map((t) => [t.lang, t.format]), [['en', 'vtt']]);
});

test('two cards of one video merge without losing a subtitle track', async () => {
  const { mergeSameVideoHls } = await import('../background/source-merge.js');
  const card = (o) => ({ kind: 'hls', duration: 60, options: [{ id: o }], urls: [], foundAt: 1 });
  const groups = new Map([['a', card('1')], ['b', { ...card('2'), subtitles: [{ id: 't', url: 'u' }] }]]);
  mergeSameVideoHls(groups);
  assert.deepEqual([...groups.values()].map((s) => s.subtitles), [[{ id: 't', url: 'u' }]]);
});

test('each host gets its referer rule once per save, not once per piece', async () => {
  const names = ['a', 'b', 'c'];
  const files = { 'https://c.test/en.m3u8': '#EXTM3U\n#EXT-X-TARGETDURATION:5\n' + names.map((n) => `#EXTINF:5,\n${n}.vtt\n`).join('') + '#EXT-X-ENDLIST' };
  for (const n of names) files[`https://c.test/${n}.vtt`] = seg(null, '00:00:01.000 --> 00:00:02.000\n' + n);
  const { subtitles, asked } = setup(files, { id: 't', url: 'https://c.test/en.m3u8', format: 'hls' });
  await subtitles.save({ tabId: 1, sourceId: 's', subtitleId: 't' });
  assert.equal(asked.length, 1);
});

const PIECES_MPD = `<MPD mediaPresentationDuration="PT10S"><Period>
  <AdaptationSet mimeType="application/ttml+xml" lang="de">
    <SegmentTemplate media="de-$Number$.ttml" duration="5" timescale="1" presentationTimeOffset="100"/>
    <Representation id="de"/></AdaptationSet>
</Period></MPD>`;

test('a DASH track in pieces is read from the manifest, joined and saved as .vtt', async () => {
  const doc = (p) => `<tt><body><div>${p}</div></body></tt>`;
  const { subtitles, saved } = setup({
    'https://c.test/a.mpd': PIECES_MPD,
    'https://c.test/de-1.ttml': doc('<p begin="101s" end="102s">Eins</p>'),
    'https://c.test/de-2.ttml': doc('<p begin="106s" end="107s">Zwei</p>'),
  }, { id: 't', url: 'https://c.test/a.mpd', key: '0/0/0', timeOffset: 100, lang: 'de', format: 'dash' });
  await subtitles.save({ tabId: 1, sourceId: 's', subtitleId: 't' });
  assert.equal(saved[0].filename, 'Videos/My film.de.vtt');
  assert.equal(saved[0].url, 'blob:WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nEins\n\n00:00:06.000 --> 00:00:07.000\nZwei\n');
});

test('a DASH card lists tracks in pieces and in MP4, each with what is needed to fetch it', () => {
  const dash = { 'https://c.test/a.mpd': { ok: true, kind: 'dash', video: [], audio: [{ key: '0/0/0', bandwidth: 1, mimeType: 'audio/mp4', family: 'mp4', codecs: 'mp4a' }], pieces: [], subtitles: [
    { url: null, key: '0/1/0', lang: 'de', name: 'de', mimeType: 'application/mp4', codecs: 'stpp.ttml.im1t', timeOffset: 3 },
    { url: 'https://c.test/fr.mp4', key: '0/2/0', lang: 'fr', name: 'fr', mimeType: 'application/mp4', codecs: 'wvtt' },
    { url: null, key: '0/3/0', lang: 'xx', name: 'xx', mimeType: 'application/x-unknown', codecs: null },
  ] } };
  const [d] = buildSources([cap({ url: 'https://c.test/a.mpd', kind: 'dash' })], ctx({ hls: dash })).sources;
  assert.deepEqual(d.subtitles.map((t) => [t.format, t.url, t.key, t.timeOffset || 0]), [
    ['dash', 'https://c.test/a.mpd', '0/1/0', 3],
    ['mp4', 'https://c.test/fr.mp4', '0/2/0', 0],
  ]);
  assert.notEqual(d.subtitles[0].id, d.subtitles[1].id);
});
