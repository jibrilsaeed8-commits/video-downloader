/**
 * file-check.js — is a "file" link really a video?
 *
 * Links found in the page (DOM scan, JS-assigned src) come with no
 * Content-Type, and some turn out to be web pages or JSON endpoints. One
 * tiny ranged request (1 byte) tells: its Content-Type, and from
 * Content-Range the full size (so the card can show it).
 */

import { contentRangeTotal, rangeHeader } from '../offscreen/http-helpers.js';

/** Content types that are never a downloadable video. */
const NON_MEDIA_CT = /^(text\/(html|css|javascript|xml)|application\/(json|javascript|xml|xhtml\+xml)|image\/)/i;

/** True for Content-Types that can't be a video (web pages, JSON, scripts, images…). */
export function isNonMediaType(contentType) {
  return Boolean(contentType) && NON_MEDIA_CT.test(String(contentType).trim());
}

/**
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{contentType: string|null, contentLength: number|null, notMedia: boolean}|null>}
 *          null when the server refused or couldn't be reached (unknown: keep the card)
 */
export async function checkFile(url, fetchImpl = fetch) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  try {
    const res = await fetchImpl(url, {
      headers: { Range: rangeHeader(0, 1) },
      credentials: 'omit', // a page must not get credentialed requests out of the extension
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || null;
    const total = contentRangeTotal(res.headers.get('content-range'));
    const length = total !== null ? total
      : res.status === 200 ? Number(res.headers.get('content-length')) || null : null;
    // An audio file (e.g. a UI sound with no file ending) is not a video either.
    const notMedia = isNonMediaType(contentType) || /^\s*audio\//i.test(contentType || '');
    return { contentType, contentLength: length || null, notMedia };
  } catch {
    return null;
  } finally {
    if (ctrl) ctrl.abort(); // headers are all we need; don't download a 200 body
  }
}
