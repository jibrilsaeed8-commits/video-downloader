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
