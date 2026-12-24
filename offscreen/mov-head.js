/**
 * mov-head.js — make the start of an MP4/MOV file playable on its own.
 *
 * A preview frame is decoded from the first few MB of a file. Many MOV files
 * (cameras, phones, editors without "fast start") keep their index, the
 * `moov` box, at the very end, after the media data (`mdat`); the start alone
 * then can't be decoded. The fix: fetch the index from where the media data
 * ends, cut the media box down to the bytes that were read, and put the index
 * after it. The index still points at the start of the media data, which is
 * all a first frame needs.
 */

const TYPE = /^[a-z0-9 ]{4}$/i;

/**
 * Top-level boxes of `bytes`, in order. The last one may run past the end.
 * A size of 0 means "to the end of the file" and is returned as Infinity.
 * @param {Uint8Array} bytes
 * @returns {{type: string, at: number, size: number, header: number}[]}
 */
export function topBoxes(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes = [];
  let at = 0;
  while (at + 8 <= bytes.length) {
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (!TYPE.test(type)) break;
    let size = dv.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > bytes.length) break;
      size = Number(dv.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = Infinity;
    if (size < header) break;
    boxes.push({ type, at, size, header });
    at += size;
  }
  return boxes;
}

/**
 * Where the index of a file starting with `head` is, when it comes after
 * media data that `head` cuts off.
 * @param {Uint8Array} head  the first bytes of the file
 * @returns {{mdatAt: number, mdatHeader: number, after: number}|null}
 *          `after` is the file offset just past the media data; null when the
 *          index is in `head` already, or the file isn't MP4/MOV
 */
export function indexAfterMedia(head) {
  const boxes = topBoxes(head);
  if (!boxes.length || boxes.some((b) => b.type === 'moov')) return null;
  const mdat = boxes[boxes.length - 1];
  if (mdat.type !== 'mdat' || !Number.isFinite(mdat.size) || mdat.at + mdat.size <= head.length) return null;
  return { mdatAt: mdat.at, mdatHeader: mdat.header, after: mdat.at + mdat.size };
}

/**
 * The whole `moov` box in `tail` (bytes read from just past the media data),
 * skipping boxes before it; null when it isn't there or was cut off.
 * @param {Uint8Array} tail
 * @returns {Uint8Array|null}
 */
export function moovIn(tail) {
  const moov = topBoxes(tail).find((b) => b.type === 'moov');
  if (!moov || moov.at + moov.size > tail.length) return null;
  return tail.subarray(moov.at, moov.at + moov.size);
}

/**
 * `head` with its media box cut to the bytes it holds, then `moov`.
 * @param {Uint8Array} head
 * @param {number} mdatAt      offset of the media box in head
 * @param {number} mdatHeader  8, or 16 for a 64-bit size
 * @param {Uint8Array} moov
 * @returns {Uint8Array} a new array; `head` is not changed
 */
export function playableHead(head, mdatAt, mdatHeader, moov) {
  const out = new Uint8Array(head.length + moov.length);
  out.set(head, 0);
  out.set(moov, head.length);
  const dv = new DataView(out.buffer);
  const size = head.length - mdatAt;
  if (mdatHeader === 16) dv.setBigUint64(mdatAt + 8, BigInt(size));
  else dv.setUint32(mdatAt, size);
  return out;
}

/** The body of each whole child box of `bytes`, by type (first one wins). */
function children(bytes) {
  const out = {};
  const list = [];
  for (const b of topBoxes(bytes)) {
    if (b.at + b.size > bytes.length) break;
    const body = bytes.subarray(b.at + b.header, b.at + b.size);
    list.push({ type: b.type, body });
    if (!(b.type in out)) out[b.type] = body;
  }
  return { first: out, all: list };
}

/**
 * Duration and video size from the index of an MP4/MOV file, for the card
 * when the page's own player can't open the file (ProRes in Firefox, say).
 * @param {Uint8Array} bytes  the start of the file with a whole `moov` box in
 *        it (the head, or the head playableHead() made)
 * @returns {{duration: number|null, width: number|null, height: number|null, hasAudio: boolean}|null}
 *          duration in seconds; width and height as shown, after any quarter
 *          turn; hasAudio: a sound track is listed; null when
 *          there is no whole index
 */
export function movieInfo(bytes) {
  const top = topBoxes(bytes).find((b) => b.type === 'moov');
  if (!top || top.at + top.size > bytes.length) return null;
  const moov = children(bytes.subarray(top.at + top.header, top.at + top.size));
  const mvhd = moov.first.mvhd;
  let duration = null;
  if (mvhd && mvhd.length >= 32) {
    const dv = new DataView(mvhd.buffer, mvhd.byteOffset, mvhd.byteLength);
    const v1 = mvhd[0] === 1;
    const scale = dv.getUint32(v1 ? 20 : 12);
    const units = v1 ? dv.getBigUint64(24) : BigInt(dv.getUint32(16));
    const unknown = v1 ? units === 0xffffffffffffffffn : units === 0xffffffffn;
    if (scale > 0 && !unknown) duration = Number(units) / scale;
  }
  let width = null;
  let height = null;
  let hasAudio = false;
  for (const t of moov.all.filter((c) => c.type === 'trak')) {
    const trak = children(t.body).first;
    const hdlr = trak.mdia && children(trak.mdia).first.hdlr;
    const kind = hdlr && hdlr.length >= 12 ? String.fromCharCode(...hdlr.subarray(8, 12)) : '';
    if (kind === 'soun') hasAudio = true;
    if (kind !== 'vide' || width) continue;
    const tkhd = trak.tkhd;
    const at = tkhd && (tkhd[0] === 1 ? 88 : 76); // width, then height (16.16)
    if (!tkhd || tkhd.length < at + 8) continue;
    const dv = new DataView(tkhd.buffer, tkhd.byteOffset, tkhd.byteLength);
    const w = Math.round(dv.getUint32(at) / 65536);
    const h = Math.round(dv.getUint32(at + 4) / 65536);
    if (!(w > 0 && h > 0)) continue;
    // The 36-byte matrix before the size turns the picture. A quarter turn
    // (a = 0, b = 1 or -1), as in portrait phone clips, swaps the sides.
    const turned = dv.getInt32(at - 36) === 0 && dv.getInt32(at - 32) !== 0;
    [width, height] = turned ? [h, w] : [w, h];
  }
  return { duration, width, height, hasAudio };
}
