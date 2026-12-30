import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U8 } from '../offscreen/m3u8-parser.js';
import { parseMpd, mpdSegments } from '../offscreen/mpd-parser.js';

const sub = (attrs) => `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",${attrs}`;

test('HLS master: subtitle renditions, resolved, once each, closed captions left out', () => {
  const r = parseM3U8([
    '#EXTM3U',
    sub('NAME="English",LANGUAGE="en",DEFAULT=YES,URI="subs/en.m3u8"'),
    sub('LANGUAGE="fr",FORCED=YES,URI="subs/fr.m3u8"'),
    sub('NAME="English again",URI="subs/en.m3u8"'),
    '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC",INSTREAM-ID="CC1"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1,SUBTITLES="s"',
    'v.m3u8',
  ].join('\n'), 'https://cdn.test/m/master.m3u8');
  assert.deepEqual(r.subtitles, [
    { url: 'https://cdn.test/m/subs/en.m3u8', lang: 'en', name: 'English', isDefault: true, forced: false },
    { url: 'https://cdn.test/m/subs/fr.m3u8', lang: 'fr', name: 'fr', isDefault: false, forced: true },
  ]);
});

const MPD = `<MPD mediaPresentationDuration="PT10S"><Period>
  <AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><BaseURL>v.mp4</BaseURL></Representation></AdaptationSet>
  <AdaptationSet contentType="text" mimeType="text/vtt" lang="en"><Label>English</Label><Role value="main"/>
    <Representation id="en"><BaseURL>https://subs.test/en.vtt</BaseURL></Representation></AdaptationSet>
  <AdaptationSet mimeType="application/mp4" codecs="stpp" lang="de"><Role value="forced-subtitle"/>
    <SegmentTemplate media="de-$Number$.m4s" initialization="de-init.mp4" duration="5" timescale="1"/>
    <Representation id="de"/></AdaptationSet>
  <AdaptationSet contentType="image" mimeType="image/jpeg"><Representation id="thumbs"/></AdaptationSet>
</Period></MPD>`;

test('DASH: text sets listed apart from video and audio', () => {
  const r = parseMpd(MPD, 'https://site.test/m/a.mpd');
  assert.equal(r.video.length, 1);
  assert.equal(r.audio.length, 0);
  assert.deepEqual(r.subtitles, [
    { url: 'https://subs.test/en.vtt', lang: 'en', name: 'English', isDefault: true, forced: false,
      key: '0/1/0', mimeType: 'text/vtt', codecs: null },
    { url: null, lang: 'de', name: 'de', isDefault: false, forced: true,
      key: '0/2/0', mimeType: 'application/mp4', codecs: 'stpp' },
  ]);
  assert.ok(r.hosts.includes('subs.test'));
});

test('DASH: a segmented subtitle track gives its pieces by key', () => {
  const { segments } = mpdSegments(MPD, 'https://site.test/m/a.mpd', '0/2/0');
  assert.equal(segments.length, 3); // init and two pieces
});

test('DASH: a subtitle track says where its timeline starts', () => {
  const [t] = parseMpd(`<MPD><Period><AdaptationSet contentType="text" mimeType="application/mp4" codecs="stpp">
    <SegmentTemplate media="s-$Number$.m4s" duration="5" timescale="1000" presentationTimeOffset="12500"/>
    <Representation id="s"/></AdaptationSet></Period></MPD>`, 'https://c.test/a.mpd').subtitles;
  assert.equal(t.timeOffset, 12.5);
});
