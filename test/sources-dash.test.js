import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSources, effectiveFilename } from '../background/sources.js';
import { cap, ctx, MASTER, masterInfo, MPD, vRep, aRep, dashInfo, dashCard, real } from './helpers/sources-fixture.js';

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
