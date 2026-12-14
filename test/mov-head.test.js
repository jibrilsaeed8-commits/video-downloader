import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topBoxes, indexAfterMedia, moovIn, playableHead, movieInfo } from '../offscreen/mov-head.js';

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

// --- movieInfo: duration and video size from the index (moov) ---

/** mvhd: version 0 (32-bit times) or 1 (64-bit). */
function mvhd(timescale, duration, version = 0) {
  const body = new Uint8Array(version ? 108 : 96);
  const dv = new DataView(body.buffer);
  dv.setUint8(0, version);
  if (version) { dv.setUint32(20, timescale); dv.setBigUint64(24, BigInt(duration)); }
  else { dv.setUint32(12, timescale); dv.setUint32(16, duration); }
  return box('mvhd', body);
}
/** tkhd with width and height as 16.16 fixed point. */
function tkhd(width, height, version = 0) {
  const body = new Uint8Array(version ? 96 : 84);
  const dv = new DataView(body.buffer);
  dv.setUint8(0, version);
  const at = version ? 88 : 76;
  dv.setUint32(at, width * 65536);
  dv.setUint32(at + 4, height * 65536);
  return box('tkhd', body);
}
function hdlr(kind) {
  const body = new Uint8Array(24);
  body.set(new TextEncoder().encode(kind), 8);
  return box('hdlr', body);
}
const trak = (kind, w, h, version = 0) => box('trak', join(tkhd(w, h, version), box('mdia', hdlr(kind))));

test('movieInfo reads the duration and the video track size', () => {
  const index = box('moov', join(mvhd(600, 15000), trak('soun', 0, 0), trak('vide', 320, 180)));
  assert.deepEqual(movieInfo(join(ftyp, index, box('mdat', filled(20, 9)))), { duration: 25, width: 320, height: 180, hasAudio: true });
});

test('movieInfo reads version 1 (64-bit) headers', () => {
  const index = box('moov', join(mvhd(90000, 3600000, 1), trak('vide', 1920, 1080, 1)));
  assert.deepEqual(movieInfo(join(ftyp, index)), { duration: 40, width: 1920, height: 1080, hasAudio: false });
});

test('movieInfo finds the index after the media too', () => {
  const index = box('moov', join(mvhd(1000, 7500), trak('vide', 1280, 720)));
  assert.deepEqual(movieInfo(join(ftyp, box('mdat', filled(30, 9)), index)), { duration: 7.5, width: 1280, height: 720, hasAudio: false });
});

test('movieInfo with no video track still gives the duration', () => {
  const index = box('moov', join(mvhd(600, 1200), trak('soun', 0, 0)));
  assert.deepEqual(movieInfo(join(ftyp, index)), { duration: 2, width: null, height: null, hasAudio: true });
});

test('movieInfo is null without a whole index', () => {
  assert.equal(movieInfo(join(ftyp, box('mdat', filled(30, 9)))), null);
  const index = box('moov', join(mvhd(600, 1200), trak('vide', 640, 360)));
  assert.equal(movieInfo(join(ftyp, index).subarray(0, 60)), null);
  assert.equal(movieInfo(new TextEncoder().encode('<!doctype html><html>')), null);
});

test('movieInfo leaves an unknown duration (all ones) out', () => {
  const index = box('moov', join(mvhd(600, 0xffffffff), trak('vide', 640, 360)));
  assert.deepEqual(movieInfo(join(ftyp, index)), { duration: null, width: 640, height: 360, hasAudio: false });
});
