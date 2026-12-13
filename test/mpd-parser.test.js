import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, isoDuration, parseMpd, mpdSegments, splitRanges } from '../offscreen/mpd-parser.js';

const MPD_URL = 'https://site.test/m/a.mpd?tok=1';

test('parseXml: local names, comments skipped, entities decoded, text kept', () => {
  const root = parseXml('<?xml version="1.0"?><mpd:MPD xmlns:mpd="x"><!-- c --><mpd:Period a=\'1\'/><BaseURL>a&amp;b</BaseURL></mpd:MPD>');
  const mpd = root.children[0];
  assert.equal(mpd.name, 'MPD');
  assert.deepEqual(mpd.children.map((c) => c.name), ['Period', 'BaseURL']);
  assert.deepEqual(mpd.children[0].attrs, { a: '1' });
  assert.equal(mpd.children[1].text, 'a&b');
});

test('isoDuration reads ISO 8601 durations', () => {
  assert.equal(isoDuration('PT1H2M3.5S'), 3723.5);
  assert.equal(isoDuration('P1DT1S'), 86401);
  assert.equal(isoDuration('PT0S'), 0);
  assert.equal(isoDuration('x'), null);
});

const TWO_PERIODS = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT610S">
  <Period id="ad" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401e">
      <Representation id="ad1" bandwidth="500000" width="640" height="360"/>
    </AdaptationSet>
  </Period>
  <Period id="main" duration="PT600S">
    <BaseURL>https://cdn.test/v/</BaseURL>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.64001f" frameRate="30000/1001">
      <Representation id="v360" bandwidth="900000" width="640" height="360"/>
      <Representation id="v720" bandwidth="2500000" width="1280" height="720"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" codecs="mp4a.40.2" lang="en">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>
      <Representation id="a1" bandwidth="128000"/>
    </AdaptationSet>
    <AdaptationSet contentType="text" mimeType="application/ttml+xml" lang="en">
      <Representation id="t1" bandwidth="1000"/>
    </AdaptationSet>
  </Period>
</MPD>`;

test('parseMpd: longest period, inherited attributes, text sets ignored, hosts', () => {
  const info = parseMpd(TWO_PERIODS, MPD_URL);
  assert.equal(info.periodIndex, 1);
  assert.equal(info.duration, 600);
  assert.equal(info.live, false);
  assert.equal(info.encrypted, false);
  assert.equal(info.video.length, 2);
  assert.equal(info.audio.length, 1);
  const [v360, v720] = info.video;
  assert.equal(v360.height, 360);
  assert.equal(v720.width, 1280);
  assert.equal(v720.codecs, 'avc1.64001f');
  assert.equal(v720.frameRate, 29.97);
  assert.equal(v720.family, 'mp4');
  assert.equal(v720.key, '1/0/1');
  const [a] = info.audio;
  assert.equal(a.lang, 'en');
  assert.equal(a.role, 'main');
  assert.equal(a.family, 'mp4');
  assert.ok(info.hosts.includes('cdn.test'));
});

test('parseMpd: ContentProtection means encrypted; type dynamic means live', () => {
  const drm = TWO_PERIODS.replace('<AdaptationSet mimeType="audio/mp4"',
    '<AdaptationSet mimeType="audio/mp4"><ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011"/></AdaptationSet><AdaptationSet mimeType="audio/mp4"');
  assert.equal(parseMpd(drm, MPD_URL).encrypted, true);
  const live = TWO_PERIODS.replace('type="static"', 'type="dynamic"');
  assert.equal(parseMpd(live, MPD_URL).live, true);
});

test('parseMpd: anything that is not an MPD throws', () => {
  assert.throws(() => parseMpd('{"clips":[]}', MPD_URL), /Not a DASH manifest/);
  assert.throws(() => parseMpd('<html><body>hi</body></html>', MPD_URL), /Not a DASH manifest/);
});

// --- segment lists ---------------------------------------------------------

const mpd = (periodAttrs, inner, top = '') => `<MPD type="static" ${top}>${'<BaseURL>cdn/</BaseURL>'}` +
  `<Period ${periodAttrs}><BaseURL>p1/</BaseURL>${inner}</Period></MPD>`;

test('SegmentTemplate $Number%05d$: count from the period length, BaseURL chain kept', () => {
  const text = mpd('duration="PT7S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate initialization="$RepresentationID$-init.mp4" media="$RepresentationID$-$Number%05d$.m4s" duration="2" timescale="1" startNumber="1"/>
    <Representation id="v720" bandwidth="1" width="1280" height="720"><BaseURL>v720/</BaseURL></Representation>
  </AdaptationSet>`);
  const { segments, wholeFile } = mpdSegments(text, MPD_URL, '0/0/0');
  const b = 'https://site.test/m/cdn/p1/v720/';
  assert.equal(wholeFile, false);
  assert.deepEqual(segments.map((s) => s.url), [b + 'v720-init.mp4', b + 'v720-00001.m4s', b + 'v720-00002.m4s', b + 'v720-00003.m4s', b + 'v720-00004.m4s']);
});

test('SegmentTimeline: $Time$ per piece, r repeats, r=-1 runs to the period end', () => {
  const text = mpd('duration="PT10S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate media="t-$Time$.m4s" timescale="1000"><SegmentTimeline><S t="0" d="2000" r="2"/><S d="1000" r="-1"/></SegmentTimeline></SegmentTemplate>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`);
  const times = mpdSegments(text, MPD_URL, '0/0/0').segments.map((s) => Number(/t-(\d+)/.exec(s.url)[1]));
  assert.deepEqual(times, [0, 2000, 4000, 6000, 7000, 8000, 9000]);
});

test('a period with no duration uses mediaPresentationDuration; r=-1 stops there', () => {
  const text = mpd('', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate media="t-$Time$-$Number$.m4s" timescale="1000" startNumber="5"><SegmentTimeline><S t="0" d="4000" r="-1"/></SegmentTimeline></SegmentTemplate>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`, 'mediaPresentationDuration="PT10S"');
  const names = mpdSegments(text, MPD_URL, '0/0/0').segments.map((s) => s.url.split('/').pop());
  assert.deepEqual(names, ['t-0-5.m4s', 't-4000-6.m4s', 't-8000-7.m4s']);
});

test('a 2-hour manifest with 2 s pieces expands to 3600 pieces quickly', () => {
  const text = mpd('duration="PT7200S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate initialization="init.mp4" media="$Number$.m4s" duration="2"/>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`);
  const t0 = Date.now();
  const { segments } = mpdSegments(text, MPD_URL, '0/0/0');
  assert.ok(Date.now() - t0 < 200);
  assert.equal(segments.length, 3601);
  assert.ok(segments[3600].url.endsWith('/3600.m4s'));
});

test('SegmentList: init and media byte ranges on the BaseURL', () => {
  const text = mpd('duration="PT4S"', `<AdaptationSet mimeType="audio/mp4">
    <Representation id="a" bandwidth="1"><BaseURL>file.mp4</BaseURL>
      <SegmentList><Initialization range="0-799"/><SegmentURL mediaRange="800-1799"/><SegmentURL mediaRange="1800-2799"/></SegmentList>
    </Representation>
  </AdaptationSet>`);
  const { segments } = mpdSegments(text, MPD_URL, '0/0/0');
  assert.ok(segments.every((s) => s.url === 'https://site.test/m/cdn/p1/file.mp4'));
  assert.deepEqual(segments.map((s) => s.byteRange), [{ offset: 0, length: 800 }, { offset: 800, length: 1000 }, { offset: 1800, length: 1000 }]);
});

test('SegmentBase: the whole file, flagged so the caller can split it', () => {
  const text = mpd('duration="PT4S"', `<AdaptationSet mimeType="video/mp4">
    <Representation id="v" bandwidth="1"><BaseURL>whole.mp4</BaseURL><SegmentBase indexRange="800-999"><Initialization range="0-799"/></SegmentBase></Representation>
  </AdaptationSet>`);
  assert.deepEqual(mpdSegments(text, MPD_URL, '0/0/0'), { wholeFile: true, segments: [{ url: 'https://site.test/m/cdn/p1/whole.mp4' }] });
});

test('splitRanges covers the file in 4 MB pieces', () => {
  const r = splitRanges('u', 9 * 2 ** 20);
  assert.equal(r.length, 3);
  assert.deepEqual(r[2], { url: 'u', byteRange: { offset: 8 * 2 ** 20, length: 2 ** 20 } });
  assert.deepEqual(r[0].byteRange, { offset: 0, length: 4 * 2 ** 20 });
});

test('an unknown quality key throws', () => {
  assert.throws(() => mpdSegments(TWO_PERIODS, MPD_URL, '0/9/9'), /Unknown DASH quality/);
  assert.throws(() => mpdSegments(TWO_PERIODS, MPD_URL, '0/0/0'), /Unknown DASH quality/); // not the period used
});

test('a quality with an init piece but no media pieces throws', () => {
  const text = mpd('duration="PT4S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate initialization="init.mp4" media="$Number$.m4s"/>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`);
  assert.throws(() => mpdSegments(text, MPD_URL, '0/0/0'), /DASH quality has no segments/);
});

// --- review fixes -----------------------------------------------------------

test('a long unquoted or unclosed attribute run is read in linear time', () => {
  const junk = '<MPD type="static"><Period><AdaptationSet src=' + 'a'.repeat(200000) + '><Representation id="v"/></AdaptationSet></Period></MPD>';
  const unclosed = '<MPD type="static" mediaPresentationDuration="PT10S' + 'x'.repeat(200000);
  for (const text of [junk, unclosed]) {
    const t0 = Date.now();
    try { parseMpd(text, MPD_URL); } catch { /* not a usable manifest: fine */ }
    assert.ok(Date.now() - t0 < 300, 'took ' + (Date.now() - t0) + ' ms');
  }
});

test('SegmentTimeline r=-1 counts from presentationTimeOffset', () => {
  const text = mpd('duration="PT10S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate media="t-$Time$.m4s" timescale="10" presentationTimeOffset="100000"><SegmentTimeline><S t="100000" d="20" r="1"/><S d="20" r="-1"/></SegmentTimeline></SegmentTemplate>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`);
  const times = mpdSegments(text, MPD_URL, '0/0/0').segments.map((s) => Number(/t-(\d+)/.exec(s.url)[1]));
  assert.deepEqual(times, [100000, 100020, 100040, 100060, 100080]);
});

test('a period with no @start starts where the previous one ends', () => {
  const text = `<MPD type="static" mediaPresentationDuration="PT100S">
    <Period id="ad" duration="PT30S"><AdaptationSet mimeType="video/mp4"><Representation id="ad" bandwidth="1"/></AdaptationSet></Period>
    <Period id="main"><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="$Number$.m4s" duration="2"/><Representation id="v" bandwidth="1"/></AdaptationSet></Period>
  </MPD>`;
  const info = parseMpd(text, MPD_URL);
  assert.equal(info.periodIndex, 1);
  assert.equal(info.duration, 70);
  assert.equal(mpdSegments(text, MPD_URL, '1/0/0').segments.length, 35);
});

test('SegmentTemplate @endNumber caps the piece count', () => {
  const text = mpd('duration="PT10S"', `<AdaptationSet mimeType="video/mp4">
    <SegmentTemplate media="$Number$.m4s" duration="2" startNumber="1" endNumber="3"/>
    <Representation id="v" bandwidth="1"/>
  </AdaptationSet>`);
  assert.deepEqual(mpdSegments(text, MPD_URL, '0/0/0').segments.map((s) => s.url.split('/').pop()), ['1.m4s', '2.m4s', '3.m4s']);
});
