/**
 * mpd-parser.js — a small MPEG-DASH manifest (.mpd) reader with no DOM, so it
 * runs in the service worker (no DOMParser there), the offscreen document and
 * node tests alike. It reads only what the extension needs: the qualities of
 * the longest period, their base URLs and segment layouts, and the DRM / live
 * flags.
 */

// The reader lives in five files; this one keeps the import path the
// service worker, the offscreen document and the tests already use.
export { parseXml } from './xml-lite.js';
export { isoDuration, parseMpd } from './mpd-manifest.js';
export { mpdSegments, splitRanges } from './mpd-segments.js';
export { mpdLiveSegments } from './mpd-live.js';
export { dashPieces, matchesDashPiece } from './mpd-pieces.js';
