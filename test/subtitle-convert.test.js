import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { toVtt } from '../background/subtitle-convert.js';

const bytes = (s) => new TextEncoder().encode(s);
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };

// A WebVTT-in-MP4 init and fragment: timescale 1000, one sample per entry of `samples`.
const wvttInit = box('moov', box('trak', box('mdia', box('mdhd', u32(0, 0, 0, 1000, 0, 0)),
  box('minf', box('stbl', box('stsd', u32(0, 1), box('wvtt', Buffer.alloc(8))))))));
function fragment(time, samples) {
  const data = samples.map(([, cue, settings]) => cue
    ? box('vttc', ...(settings ? [box('sttg', Buffer.from(settings))] : []), box('payl', Buffer.from(cue)))
    : box('vtte'));
  const moof = (offset) => box('moof', box('traf', box('tfhd', u32(0x020000, 1)), box('tfdt', u32(0, time)),
    box('trun', u32(0x301, samples.length, offset), ...samples.map(([ms], i) => u32(ms, data[i].length)))));
  return Buffer.concat([moof(moof(0).length + 8), box('mdat', ...data)]);
}

test('wvtt: cue times come from the sample table; a cue split across samples is one cue', () => {
  const out = toVtt([wvttInit,
    fragment(0, [[1000], [1000, 'Hello'], [2000, 'Long', 'line:0']]),
    fragment(4000, [[1000, 'Long', 'line:0'], [1000], [500, 'Bye']])]);
  assert.equal(out, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n00:00:02.000 --> 00:00:05.000 line:0\nLong\n\n00:00:06.000 --> 00:00:06.500\nBye\n');
});

test('stpp: a real MP4 written by ffmpeg becomes VTT, breaks and entities kept', () => {
  const out = toVtt([fs.readFileSync(new URL('./fixtures/subtitles-stpp.mp4', import.meta.url))]);
  assert.equal(out, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst line\n\n00:00:02.000 --> 00:00:04.000\nTwo\nrows &amp; é\n\n00:00:05.000 --> 00:00:06.000\nLast\n');
});

test('TTML pieces: prefixes, frames, ticks and offsets; a repeated cue appears once', () => {
  const doc = (body) => bytes(`<?xml version="1.0"?><tt:tt xmlns:tt="http://www.w3.org/ns/ttml" ttp:frameRate="25" ttp:tickRate="1000"><tt:body><tt:div>${body}</tt:div></tt:body></tt:tt>`);
  const out = toVtt([
    doc('<tt:p begin="00:00:01:05" end="2500t">\n   one\n   two</tt:p><tt:p begin="3s" dur="500ms">x &lt; y</tt:p>'),
    doc('<tt:p begin="3s" dur="500ms">x &lt; y</tt:p><tt:p begin="1m" end="61s"></tt:p>'),
  ]);
  assert.equal(out, 'WEBVTT\n\n00:00:01.200 --> 00:00:02.500\none two\n\n00:00:03.000 --> 00:00:03.500\nx &lt; y\n');
});

test('plain VTT pieces pass through; the presentation offset is taken off', () => {
  const piece = bytes('WEBVTT\n\n00:00:10.000 --> 00:00:12.000\nLate start\n');
  assert.match(toVtt([piece], 10), /00:00:00\.000 --> 00:00:02\.000\nLate start/);
});

test('anything else is refused', () => {
  assert.throws(() => toVtt([bytes('<html>nope</html>')]), /format/);
});
