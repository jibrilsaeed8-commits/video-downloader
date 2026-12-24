// Shared MP4 box builders for the tests that read or probe movie headers.

/** One box: 4-byte size, 4-byte type, body. `large` writes a 64-bit size. */
export function box(type, body, large = false) {
  const head = large ? 16 : 8;
  const out = new Uint8Array(head + body.length);
  const dv = new DataView(out.buffer);
  if (large) { dv.setUint32(0, 1); dv.setBigUint64(8, BigInt(out.length)); }
  else dv.setUint32(0, out.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, head);
  return out;
}
export const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
export const filled = (n, v) => new Uint8Array(n).fill(v);

/** mvhd: version 0 (32-bit times) or 1 (64-bit). */
export function mvhd(timescale, duration, version = 0) {
  const body = new Uint8Array(version ? 108 : 96);
  const dv = new DataView(body.buffer);
  dv.setUint8(0, version);
  if (version) { dv.setUint32(20, timescale); dv.setBigUint64(24, BigInt(duration)); }
  else { dv.setUint32(12, timescale); dv.setUint32(16, duration); }
  return box('mvhd', body);
}
/** tkhd with width and height as 16.16 fixed point; `rotate`: the matrix's [a, b] (default: unrotated). */
export function tkhd(width, height, version = 0, rotate = [0x10000, 0]) {
  const body = new Uint8Array(version ? 96 : 84);
  const dv = new DataView(body.buffer);
  dv.setUint8(0, version);
  const at = version ? 88 : 76;
  dv.setInt32(at - 36, rotate[0]);
  dv.setInt32(at - 32, rotate[1]);
  dv.setUint32(at, width * 65536);
  dv.setUint32(at + 4, height * 65536);
  return box('tkhd', body);
}
export function hdlr(kind) {
  const body = new Uint8Array(24);
  body.set(new TextEncoder().encode(kind), 8);
  return box('hdlr', body);
}
export const trak = (kind, w, h, version = 0, rotate = undefined) =>
  box('trak', join(tkhd(w, h, version, rotate), box('mdia', hdlr(kind))));
