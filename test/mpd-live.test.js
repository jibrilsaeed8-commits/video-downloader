import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mpdLiveSegments, parseMpd } from '../offscreen/mpd-parser.js';

const AST = '2026-01-01T00:00:00Z';
const T0 = Date.parse(AST);
const URL_ = 'https://cdn.example/live/stream.mpd';

function numbered({ type = 'dynamic', tsbd = 'PT10S', extra = '' } = {}) {
  return `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="${type}" availabilityStartTime="${AST}"
     timeShiftBufferDepth="${tsbd}" minimumUpdatePeriod="PT4S" ${extra}>
  <Period id="p0" start="PT0S">
    <AdaptationSet mimeType="video/mp4" contentType="video">
      <SegmentTemplate timescale="1000" duration="2000" startNumber="10"
        initialization="v_init.mp4" media="v_$Number$.m4s"/>
      <Representation id="v1" bandwidth="800000" width="640" height="360" codecs="avc1.4d401e"/>
    </AdaptationSet>
  </Period>
</MPD>`;
}

test('a numbered live template lists the pieces available now, inside the time-shift window', () => {
  const r = mpdLiveSegments(numbered(), URL_, '0/0/0', T0 + 100_000);
  assert.equal(r.live, true);
  assert.equal(r.targetDuration, 2);
  assert.equal(r.updateSeconds, 4);
  assert.deepEqual(r.segments[0], { url: 'https://cdn.example/live/v_init.mp4', init: true });
  const media = r.segments.slice(1);
  // 100 s in, 2 s pieces: piece index 48 is the newest kept one clear of clock skew; 10 s window = 5 pieces.
  assert.deepEqual(media.map((s) => s.seq), [54, 55, 56, 57, 58]);
  assert.equal(media[0].url, 'https://cdn.example/live/v_54.m4s');
  assert.ok(media.every((s) => s.duration === 2));
});

test('a live timeline lists its S entries, numbered from startNumber', () => {
  const text = `<MPD type="dynamic" availabilityStartTime="${AST}"><Period start="PT0S">
    <AdaptationSet mimeType="audio/mp4" contentType="audio">
      <SegmentTemplate timescale="48000" startNumber="7" initialization="a_init.mp4" media="a_$Time$.m4s">
        <SegmentTimeline><S t="96000" d="96000" r="2"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/>
    </AdaptationSet></Period></MPD>`;
  const r = mpdLiveSegments(text, URL_, '0/0/0', T0 + 60_000);
  const media = r.segments.filter((s) => !s.init);
  assert.deepEqual(media.map((s) => s.seq), [7, 8, 9]);
  assert.deepEqual(media.map((s) => s.url.split('/').pop()), ['a_96000.m4s', 'a_192000.m4s', 'a_288000.m4s']);
  assert.equal(media[0].duration, 2);
});

test('a manifest that turned static (the stream ended) lists every piece and says it is not live', () => {
  const text = numbered({ type: 'static', extra: 'mediaPresentationDuration="PT10S"' });
  const r = mpdLiveSegments(text, URL_, '0/0/0', T0 + 999_000);
  assert.equal(r.live, false);
  assert.deepEqual(r.segments.filter((s) => !s.init).map((s) => s.seq), [10, 11, 12, 13, 14]);
});

test('a new period: the quality is found in the newest period', () => {
  const text = `<MPD type="dynamic" availabilityStartTime="${AST}" timeShiftBufferDepth="PT4S">
    <Period id="a" start="PT0S" duration="PT50S"><AdaptationSet mimeType="video/mp4" contentType="video">
      <SegmentTemplate timescale="1" duration="2" media="old_$Number$.m4s"/><Representation id="v" bandwidth="1"/></AdaptationSet></Period>
    <Period id="b" start="PT50S"><AdaptationSet mimeType="video/mp4" contentType="video">
      <SegmentTemplate timescale="1" duration="2" startNumber="1" media="new_$Number$.m4s"/><Representation id="v" bandwidth="1"/></AdaptationSet></Period>
  </MPD>`;
  assert.equal(parseMpd(text, URL_).periodIndex, 1);
  const r = mpdLiveSegments(text, URL_, '0/0/0', T0 + 70_000);
  // 20 s into period b: newest kept index 8 (number 9); 4 s window = 2 pieces.
  assert.deepEqual(r.segments.map((s) => s.url.split('/').pop()), ['new_8.m4s', 'new_9.m4s']);
});

test('a numbered live template without a clock is refused', () => {
  const text = numbered().replace(/availabilityStartTime="[^"]*"/, '');
  assert.throws(() => mpdLiveSegments(text, URL_, '0/0/0', T0), /clock/);
});
