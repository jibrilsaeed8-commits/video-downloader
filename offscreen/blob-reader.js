/**
 * blob-reader.js — read a response body into a Blob without holding it all
 * in page memory.
 *
 * Chunks are folded into a Blob every `flushBytes`. The browser keeps a large
 * Blob on disk, so a multi-GB file doesn't sit in JS memory as an array of
 * chunks (that would crash the offscreen page and every job in it).
 */

/** How much is read before it is folded into the Blob. */
export const FLUSH_BYTES = 64 * 1024 * 1024;

/**
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 * @param {{type?: string, maxBytes?: number, flushBytes?: number, onBytes?: (bytes: number) => void}} [o]
 *        maxBytes: give up (and cancel the body) as soon as it is passed
 * @returns {Promise<Blob>}
 */
export async function readIntoBlob(reader, o = {}) {
  const flushBytes = o.flushBytes || FLUSH_BYTES;
  const type = o.type || 'application/octet-stream';
  let blob = new Blob([], { type });
  let chunks = [];
  let pending = 0;
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (o.maxBytes && bytes > o.maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('This file is too big to convert to MP3 in the browser.');
    }
    chunks.push(value);
    pending += value.byteLength;
    if (pending >= flushBytes) {
      blob = new Blob([blob, ...chunks], { type });
      chunks = [];
      pending = 0;
    }
    if (o.onBytes) o.onBytes(bytes);
  }
  return chunks.length ? new Blob([blob, ...chunks], { type }) : blob;
}
