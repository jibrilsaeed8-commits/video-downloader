import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topBoxes, indexAfterMedia, moovIn, playableHead } from '../offscreen/mov-head.js';

/** One box: 4-byte size, 4-byte type, body. `large` writes a 64-bit size. */
function box(type, body, large = false) {
  const head = large ? 16 : 8;
  const out = new Uint8Array(head + body.length);
  const dv = new DataView(out.buffer);
  if (large) { dv.setUint32(0, 1); dv.setBigUint64(8, BigInt(out.length)); }
  else dv.setUint32(0, out.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, head);
  return out;
}
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const filled = (n, v) => new Uint8Array(n).fill(v);

const ftyp = box('ftyp', filled(12, 1));
const wide = box('wide', new Uint8Array(0));
const moov = box('moov', filled(40, 7));

test('topBoxes lists boxes in order, the last one may run past the end', () => {
  const file = join(ftyp, wide, box('mdat', filled(100, 9)));
  const boxes = topBoxes(file.subarray(0, 50));
  assert.deepEqual(boxes.map((b) => [b.type, b.at, b.size, b.header]),
    [['ftyp', 0, 20, 8], ['wide', 20, 8, 8], ['mdat', 28, 108, 8]]);
});

test('topBoxes reads a 64-bit box size', () => {
  const file = join(ftyp, box('mdat', filled(30, 9), true));
  const [, mdat] = topBoxes(file);
  assert.deepEqual([mdat.type, mdat.at, mdat.size, mdat.header], ['mdat', 20, 46, 16]);
});

test('indexAfterMedia: index after media data that the start cuts off', () => {
  const file = join(ftyp, wide, box('mdat', filled(100, 9)), moov);
  assert.deepEqual(indexAfterMedia(file.subarray(0, 60)), { mdatAt: 28, mdatHeader: 8, after: 136 });
});

test('indexAfterMedia: null when the index is in the start already', () => {
  const file = join(ftyp, moov, wide, box('mdat', filled(100, 9)));
  assert.equal(indexAfterMedia(file.subarray(0, 80)), null);
});

test('indexAfterMedia: null when the media data runs to the end of the file (size 0)', () => {
  const mdat = box('mdat', filled(100, 9));
  new DataView(mdat.buffer).setUint32(0, 0);
  assert.equal(indexAfterMedia(join(ftyp, mdat).subarray(0, 60)), null);
});

test('indexAfterMedia: null for bytes that are not an MP4/MOV file', () => {
  assert.equal(indexAfterMedia(new TextEncoder().encode('<!doctype html><title>x</title>')), null);
});

test('moovIn finds the index after other boxes, and only when it is whole', () => {
  const tail = join(box('free', filled(10, 0)), moov);
  assert.deepEqual([...moovIn(tail)], [...moov]);
  assert.equal(moovIn(tail.subarray(0, tail.length - 1)), null);
  assert.equal(moovIn(box('free', filled(10, 0))), null);
});

test('playableHead cuts the media box to what was read and adds the index after it', () => {
  const file = join(ftyp, wide, box('mdat', filled(100, 9)), moov);
  const head = file.subarray(0, 60);
  const out = playableHead(head, 28, 8, moov);
  assert.deepEqual(topBoxes(out).map((b) => [b.type, b.at, b.size]),
    [['ftyp', 0, 20], ['wide', 20, 8], ['mdat', 28, 32], ['moov', 60, 48]]);
  assert.deepEqual([...out.subarray(36, 60)], [...head.subarray(36, 60)]); // media bytes kept
  assert.equal(head[31], 108); // the input is not changed
});

test('playableHead patches a 64-bit media box size', () => {
  const file = join(ftyp, box('mdat', filled(100, 9), true), moov);
  const out = playableHead(file.subarray(0, 70), 20, 16, moov);
  assert.deepEqual(topBoxes(out).map((b) => [b.type, b.size]), [['ftyp', 20], ['mdat', 50], ['moov', 48]]);
});
