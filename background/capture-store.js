/**
 * capture-store.js — pure: how captures are keyed, merged and upgraded when a
 * URL is reported more than once, and which file captures are pieces of a DASH
 * stream. No chrome.* APIs here.
 */

import { matchesDashPiece } from '../offscreen/mpd-parser.js';
import { classifyMedia } from './capture-classify.js';

/**
 * Query params that only select a byte range / request counter of one stream.
 * Stripping them makes chunked fetches of the same file dedup to one entry.
 */
const RANGE_PARAMS = new Set([
  'range', 'rn', 'rbuf', 'bytestart', 'byteend', 'byte_start', 'byte_end',
]);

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
