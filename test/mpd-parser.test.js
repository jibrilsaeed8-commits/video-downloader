import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, isoDuration, parseMpd } from '../offscreen/mpd-parser.js';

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
