/**
 * media-utils.js — pure helpers shared by the service worker (and unit tests).
 * No chrome.* APIs here. Re-exports the capture helpers from the modules
 * they live in, so existing imports keep working.
 */

export { classifyMedia, isSegmentUrl, isExtractorOwned, ignoredCapture } from './capture-classify.js';
export { reachesPrivate } from './private-address.js';
export {
  dedupKey, resolveKind, upgradedKind, mergeCapture, tabDashPieces, isDashPieceCapture,
} from './capture-store.js';
