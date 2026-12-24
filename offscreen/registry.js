/**
 * registry.js — the jobs running in the offscreen document, by requestId. The
 * router reads them for duplicate checks, hls.status, hls.cancel and whether
 * ffmpeg is free for a thumbnail; the jobs remove themselves when they end.
 */

/** @type {Map<string, AbortController>} requestId → controller */
const activeDownloads = new Map();
/** @type {Map<string, {ctrl: AbortController, rec: {stop(): void}}>} live recordings */
const recordings = new Map();

export { activeDownloads, recordings };
