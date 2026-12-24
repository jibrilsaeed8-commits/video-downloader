/**
 * http-helpers.js — small request/response helpers shared by background/ and
 * offscreen/. No chrome.* use, so the service worker, the offscreen page and
 * node tests can all import it.
 */

/** Hostname of an http(s) URL, else null (bad URL, blob:, data:, …). */
export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/** Range header value for `length` bytes starting at `offset` ("bytes=100-149"). */
export function rangeHeader(offset, length) {
  return 'bytes=' + offset + '-' + (offset + length - 1);
}

/** Full size from a Content-Range value ("bytes 0-0/12345"), or null when absent or "*". */
export function contentRangeTotal(value) {
  const m = /\/(\d+)\s*$/.exec(value || '');
  return m ? Number(m[1]) : null;
}

/** True when a Content-Range value says the part begins at byte `start`. */
export function contentRangeStartsAt(value, start) {
  return (value || '').startsWith('bytes ' + start + '-');
}

/**
 * Chunks of a response body until at least `max` bytes are in (the last chunk
 * is kept whole, so the total can pass `max`); the rest is not downloaded.
 */
export async function readChunks(res, max) {
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
  }
  reader.cancel().catch(() => {});
  return chunks;
}

/** One Uint8Array from chunks. */
export function joinChunks(chunks) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** Up to `max` bytes of a response body, trimmed to `max`; the rest is not downloaded. */
export async function readCapped(res, max) {
  return joinChunks(await readChunks(res, max)).subarray(0, max);
}
