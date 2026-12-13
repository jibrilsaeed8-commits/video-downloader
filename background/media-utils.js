/**
 * media-utils.js — pure helpers shared by the service worker (and unit tests).
 * No chrome.* APIs here.
 */

import { isNonMediaType } from './file-check.js';
import { matchesDashPiece } from '../offscreen/mpd-parser.js';

const PROGRESSIVE_CT = /^(video\/mp4|video\/webm|video\/quicktime|video\/x-matroska)/i;
const HLS_CT = /^(application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)/i;
const DASH_CT = /^application\/dash\+xml/i;

const PROGRESSIVE_EXT = /\.(mp4|webm|mov|mkv|m4v)(\?|#|$)/i;
const HLS_EXT = /\.m3u8(\?|#|$)/i;
const DASH_EXT = /\.mpd(\?|#|$)/i;
export const SEGMENT_EXT = /\.(ts|m4s|aac|cmfa|cmfv)$/i;
/** Audio files: the network sniffer never captures them; page-scan reports of them are UI sounds. */
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|flac|m4a|weba|mid|midi)$/i;

/**
 * Query params that only select a byte range / request counter of one stream.
 * Stripping them makes chunked fetches of the same file dedup to one entry.
 */
const RANGE_PARAMS = new Set([
  'range', 'rn', 'rbuf', 'bytestart', 'byteend', 'byte_start', 'byte_end',
]);

function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Classify a URL + content-type into a media kind.
 * Playlists are checked before progressive so an `.m3u8` served with a
 * generic type is never treated as a direct file.
 * @param {string} url
 * @param {string|null} contentType  base type, no params
 * @returns {'progressive'|'hls'|'dash'|null}
 */
export function classifyMedia(url, contentType) {
  const pathname = pathOf(url);
  const ct = contentType || '';

  if (HLS_CT.test(ct) || HLS_EXT.test(pathname)) return 'hls';
  if (DASH_CT.test(ct) || DASH_EXT.test(pathname)) return 'dash';
  // A ".mp4" address that answers with a web page or JSON is not a video.
  if (PROGRESSIVE_CT.test(ct) || (PROGRESSIVE_EXT.test(pathname) && !isNonMediaType(ct))) return 'progressive';
  return null;
}

/** True for HLS/DASH segment chunks, which are noise in the capture list. */
export function isSegmentUrl(url) {
  return SEGMENT_EXT.test(pathOf(url));
}

/**
 * True for URLs that a site extractor already covers better than the sniffer
 * (YouTube's googlevideo chunk requests).
 */
export function isExtractorOwned(url) {
  try {
    const u = new URL(url);
    return /(^|\.)googlevideo\.com$/i.test(u.hostname) && u.pathname === '/videoplayback';
  } catch {
    return false;
  }
}

/**
 * True for a page-scan or page-hook capture that gets no card: a URL a site
 * extractor owns (e.g. YouTube ad / hover-preview clips played through a plain
 * <video>), or an audio file (e.g. YouTube's voice-search sounds played
 * through <audio>). Extractor captures are never ignored.
 * @param {{url: string, extractor?: boolean}} entry
 * @returns {boolean}
 */
export function ignoredCapture(entry) {
  return !entry.extractor && (isExtractorOwned(entry.url) || AUDIO_EXT.test(pathOf(entry.url)));
}

/**
 * The piece lists of a tab's probed DASH manifests.
 * @param {Array<{url: string, kind: string}>} entries  the tab's captures
 * @param {(url: string) => object|undefined} infoOf  probe result by manifest URL
 * @returns {object[]}  `pieces` of each ok DashInfo
 */
export function tabDashPieces(entries, infoOf) {
  return entries
    .filter((e) => e.kind === 'dash')
    .map((e) => infoOf(e.url))
    .filter((info) => info && info.ok && info.pieces)
    .map((info) => info.pieces);
}

/**
 * True for a file capture that is really a piece of a DASH stream on the page
 * (e.g. `seg_12.m4v`): the DASH card covers it, so it gets no FILE card.
 * Extractor captures are never pieces.
 * @param {{url: string, kind: string, extractor?: boolean}} entry
 * @param {object[]} piecesList  from tabDashPieces
 */
export function isDashPieceCapture(entry, piecesList) {
  return entry.kind === 'progressive' && !entry.extractor
    && piecesList.some((pieces) => matchesDashPiece(entry.url, pieces));
}

/**
 * Normalised key for deduplication: the URL without range/counter params
 * and without a fragment.
 * @param {string} url
 * @returns {string}
 */
export function dedupKey(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  for (const name of [...u.searchParams.keys()]) {
    if (RANGE_PARAMS.has(name.toLowerCase())) u.searchParams.delete(name);
  }
  u.hash = '';
  return u.href;
}

/** Kinds ordered by how specific they are; a capture may upgrade, never downgrade. */
const KIND_RANK = { progressive: 0, dash: 1, hls: 1, ciphered: 1 };

/**
 * Decide the kind for a DOM/extractor-supplied entry. DOM scans don't know the
 * content type, so they report 'progressive'; reclassify by URL.
 * @param {object} partial  entry fields from a content script
 * @returns {string}
 */
export function resolveKind(partial) {
  const claimed = partial.kind || 'progressive';
  if (claimed !== 'progressive') return claimed;
  return classifyMedia(partial.url, partial.contentType || null) || 'progressive';
}

/**
 * If `incoming` describes the same stream as `existing` with a more specific
 * kind, return the upgraded kind; otherwise null.
 */
export function upgradedKind(existing, incoming) {
  const a = KIND_RANK[existing.kind] ?? 0;
  const b = KIND_RANK[incoming.kind] ?? 0;
  return b > a ? incoming.kind : null;
}

/**
 * Merge a re-sent capture into the stored one: fill fields that are still
 * null/undefined, keep existing values, and upgrade `kind` if more specific.
 * `hint` is kept only when both reports are hints.
 * @returns {object} a new object
 */
export function mergeCapture(existing, incoming) {
  const out = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'kind' || k === 'id') continue;
    if ((out[k] === null || out[k] === undefined) && v !== null && v !== undefined) out[k] = v;
  }
  // A hint (URL found in a page script) stays a hint only while every report
  // of the URL was one: a real report (network / DOM) clears it.
  if (existing.hint === true && incoming.hint === true) out.hint = true;
  else delete out.hint;
  const kind = upgradedKind(existing, incoming);
  if (kind) out.kind = kind;
  return out;
}
