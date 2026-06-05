/**
 * offscreen.js — ES module entry point for the offscreen document.
 *
 * Handles messages from the service worker:
 *   hls.probe      — fetch + parse playlist, return kind/variants/encrypted
 *   hls.download   — download segments, mux to MP4, return blob URL
 *   hls.cancel     — abort an in-progress download
 */

'use strict';

import { parseM3U8 } from './m3u8-parser.js';
import { HlsDownload } from './hls-downloader.js';
import { muxTsToMp4 } from './ffmpeg-loader.js';

/** @type {Map<string, AbortController>} requestId → controller */
const activeDownloads = new Map();

/**
 * Handle incoming messages. Returns true when the response is async.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const { type } = message;

  // ----------------------------------------------------------------
  if (type === 'hls.probe') {
    handleProbe(message.url)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // async
  }

  // ----------------------------------------------------------------
  if (type === 'hls.download') {
    const { requestId, mediaPlaylistUrl, concurrency } = message;
    handleDownload(requestId, mediaPlaylistUrl, concurrency)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // async
  }

  // ----------------------------------------------------------------
  if (type === 'hls.cancel') {
    const { requestId } = message;
    const ctrl = activeDownloads.get(requestId);
    if (ctrl) {
      ctrl.abort();
      activeDownloads.delete(requestId);
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

// ============================================================
// hls.probe
// ============================================================

/**
 * Fetch and parse an HLS playlist URL.
 * @param {string} url
 * @returns {Promise<object>}
 */
async function handleProbe(url) {
  const resp = await fetch(url, { credentials: 'omit' });
  if (!resp.ok) throw new Error('Playlist fetch failed: ' + resp.status);
  const text = await resp.text();
  const parsed = parseM3U8(text, url);

  if (parsed.kind === 'master') {
    return { kind: 'master', variants: parsed.variants };
  }
  return {
    kind: 'media',
    encrypted: parsed.encrypted,
    totalDuration: parsed.totalDuration,
    targetDuration: parsed.targetDuration,
  };
}

// ============================================================
// hls.download
// ============================================================

/**
 * Download all segments and mux to MP4.
 * Streams progress back via sendMessage.
 * @param {string} requestId
 * @param {string} mediaPlaylistUrl
 * @param {number} concurrency
 * @returns {Promise<{blobUrl: string, sizeBytes: number}>}
 */
async function handleDownload(requestId, mediaPlaylistUrl, concurrency) {
  const ctrl = new AbortController();
  activeDownloads.set(requestId, ctrl);

  let tsBytes;
  try {
    const dl = new HlsDownload({
      playlistUrl: mediaPlaylistUrl,
      concurrency: concurrency || 4,
      signal: ctrl.signal,
      onProgress: ({ done, total, bytes }) => {
        // Best-effort — fire-and-forget; SW relays to popup
        chrome.runtime.sendMessage({
          type: 'hls.progress',
          requestId,
          done,
          total,
          bytes,
        }).catch(() => { /* popup may be closed */ });
      },
    });

    tsBytes = await dl.start();
  } finally {
    activeDownloads.delete(requestId);
  }

  // Signal muxing phase
  chrome.runtime.sendMessage({
    type: 'hls.progress',
    requestId,
    phase: 'muxing',
  }).catch(() => {});

  const mp4Bytes = await muxTsToMp4(tsBytes);

  const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
  const blobUrl = URL.createObjectURL(blob);

  return { blobUrl, sizeBytes: mp4Bytes.byteLength };
}
