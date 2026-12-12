/**
 * offscreen.js — ES module entry point for the offscreen document.
 *
 * Handles messages from the service worker:
 *   hls.probe      — fetch + parse playlist, return kind/variants/encrypted
 *   hls.download   — start a job; replies at once with {ok, started}. The
 *                    result arrives later as a separate `hls.finished` message
 *                    so no long-lived reply channel depends on the SW staying
 *                    alive for the whole download.
 *   hls.cancel     — abort an in-progress job (fetch or mux phase)
 *   hls.revoke     — release a finished blob URL once the browser saved it
 *   hls.status     — reply {ok, active: [requestId…]} (the SW fails jobs missing here)
 *   file.download  — fetch one direct file into a blob (for servers that refuse
 *                    chrome.downloads without the site's Referer); reports
 *                    through the same hls.progress / hls.finished messages
 *
 * Sends to the service worker:
 *   hls.progress   — {requestId, done, total, bytes} | {requestId, phase}
 *   hls.finished   — {requestId, ok, blobUrl?, sizeBytes?, error?, cancelled?}
 */

'use strict';

import { parseM3U8 } from './m3u8-parser.js';
import { fetchMediaPlaylist, downloadSegments, isAbort } from './hls-downloader.js';
import { getFFmpeg, execAbortable, isLive, toBytes } from './ffmpeg-loader.js';

/** @type {Map<string, AbortController>} requestId → controller */
const activeDownloads = new Map();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const { type } = message;

  if (type === 'hls.probe') {
    handleProbe(message.url)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // async
  }

  if (type === 'hls.download') {
    const { requestId, mediaPlaylistUrl, audioPlaylistUrl, concurrency } = message;
    const mode = message.mode === 'audio' ? 'audio' : 'av';
    if (activeDownloads.has(requestId)) {
      sendResponse({ ok: false, error: 'duplicate requestId' });
      return false;
    }
    const ctrl = new AbortController();
    activeDownloads.set(requestId, ctrl);

    runJob(requestId, mediaPlaylistUrl, audioPlaylistUrl, concurrency, ctrl.signal, mode)
      .then((result) => finished({ requestId, ok: true, ...result }))
      .catch((err) => {
        const cancelled = isAbort(err) || ctrl.signal.aborted;
        finished({
          requestId,
          ok: false,
          cancelled,
          error: cancelled ? 'Cancelled' : (err && err.message) || String(err),
        });
      })
      .finally(() => activeDownloads.delete(requestId));

    sendResponse({ ok: true, started: true });
    return false;
  }

  if (type === 'file.download') {
    const { requestId, url } = message;
    if (activeDownloads.has(requestId) || typeof url !== 'string') {
      sendResponse({ ok: false, error: 'bad file.download request' });
      return false;
    }
    const ctrl = new AbortController();
    activeDownloads.set(requestId, ctrl);
    runFile(requestId, url, ctrl.signal)
      .then((result) => finished({ requestId, ok: true, ...result }))
      .catch((err) => {
        const cancelled = isAbort(err) || ctrl.signal.aborted;
        finished({ requestId, ok: false, cancelled, error: cancelled ? 'Cancelled' : (err && err.message) || String(err) });
      })
      .finally(() => activeDownloads.delete(requestId));
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (type === 'hls.cancel') {
    const ctrl = activeDownloads.get(message.requestId);
    if (ctrl) ctrl.abort();
    sendResponse({ ok: true });
    return false;
  }

  if (type === 'hls.status') {
    sendResponse({ ok: true, active: [...activeDownloads.keys()] });
    return false;
  }

  if (type === 'hls.revoke') {
    if (typeof message.blobUrl === 'string' && message.blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(message.blobUrl);
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

function finished(msg) {
  chrome.runtime.sendMessage({ type: 'hls.finished', ...msg }).catch(() => {
    // SW unreachable: nobody can save this blob, so free it.
    if (msg.blobUrl) URL.revokeObjectURL(msg.blobUrl);
  });
}

// ============================================================
// file.download
// ============================================================

/** Progress messages at most this often. */
const FILE_PROGRESS_MS = 500;

/**
 * Fetch a whole file into a blob. The service worker's declarativeNetRequest
 * rule adds the site's Referer to this request (it can't reach chrome.downloads).
 * @returns {Promise<{blobUrl: string, sizeBytes: number}>}
 */
async function runFile(requestId, url, signal) {
  const res = await fetch(url, { signal, credentials: 'include' });
  if (!res.ok) throw new Error('Server refused the file (HTTP ' + res.status + ')');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let bytes = 0;
  let last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.length;
    if (Date.now() - last >= FILE_PROGRESS_MS) {
      last = Date.now();
      chrome.runtime.sendMessage({ type: 'hls.progress', requestId, done: 0, total, bytes }).catch(() => {});
    }
  }
  const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
  return { blobUrl: URL.createObjectURL(blob), sizeBytes: blob.size };
}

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
// hls.download job
// ============================================================

/**
 * Download the video (and optional separate audio) playlist and mux to MP4.
 *
 * Memory: each segment is written straight into ffmpeg's virtual FS as it
 * arrives (writeFile transfers the buffer, so JS keeps no copy). ffmpeg reads
 * the parts through the `concat:` protocol, which is a byte-level join, so
 * it works for both MPEG-TS and fMP4 (init segment first). Inputs are deleted
 * before the output is read back.
 *
 * @param {string} requestId
 * @param {string} videoUrl
 * @param {string|null} audioUrl
 * @param {number} concurrency
 * @param {AbortSignal} signal
 * @param {'av'|'audio'} [mode]  'audio': only the audio, as .m4a — from the
 *   separate audio rendition when there is one, else stripped from the variant
 * @returns {Promise<{blobUrl: string, sizeBytes: number}>}
 */
async function runJob(requestId, videoUrl, audioUrl, concurrency, signal, mode = 'av') {
  const progress = (extra) => {
    chrome.runtime.sendMessage({ type: 'hls.progress', requestId, ...extra })
      .catch(() => { /* SW asleep / popup closed */ });
  };

  // Load ffmpeg first: fail fast if vendor files are missing, before
  // spending minutes downloading.
  const ffmpeg = await getFFmpeg();
  if (signal.aborted) throw new Error('cancelled');

  const tag = 'j' + requestId.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  const audioOnly = mode === 'audio';
  const tracks = audioOnly
    ? [{ name: 'a', url: audioUrl || videoUrl }]
    : [{ name: 'v', url: videoUrl }];
  if (!audioOnly && audioUrl) tracks.push({ name: 'a', url: audioUrl });

  for (const t of tracks) {
    t.segments = (await fetchMediaPlaylist(t.url, signal)).segments;
    if (t.segments.length === 0) throw new Error('Playlist has no segments');
    t.files = t.segments.map((_, i) => tag + '_' + t.name + '_' + String(i).padStart(5, '0'));
  }

  const total = tracks.reduce((n, t) => n + t.segments.length, 0);
  const written = new Set();
  const outFile = tag + (audioOnly ? '_out.m4a' : '_out.mp4');
  let done = 0;
  let bytes = 0;

  try {
    for (const t of tracks) {
      await downloadSegments({
        segments: t.segments,
        concurrency: concurrency || 4,
        signal,
        onSegment: async (idx, data) => {
          await ffmpeg.writeFile(t.files[idx], data);
          written.add(t.files[idx]);
        },
        onFetched: (n) => {
          done++;
          bytes += n;
          progress({ done, total, bytes });
        },
      });
    }

    progress({ phase: 'muxing' });

    const args = [];
    for (const t of tracks) args.push('-i', 'concat:' + t.files.join('|'));
    if (audioOnly) {
      args.push('-vn', '-c:a', 'copy');
    } else {
      if (tracks.length > 1) args.push('-map', '0:v:0?', '-map', '1:a:0');
      args.push('-c', 'copy');
    }
    args.push('-bsf:a', 'aac_adtstoasc', outFile);

    await execAbortable(ffmpeg, args, signal);

    // Free inputs before reading the output back (lower peak memory).
    await deleteAll(ffmpeg, written);
    const out = toBytes(await ffmpeg.readFile(outFile));
    try { await ffmpeg.deleteFile(outFile); } catch { /* ignore */ }
    if (signal.aborted) throw new Error('cancelled');

    const blobUrl = URL.createObjectURL(new Blob([out], { type: audioOnly ? 'audio/mp4' : 'video/mp4' }));
    return { blobUrl, sizeBytes: out.byteLength };
  } finally {
    // On failure/cancel, clean up whatever reached the FS — unless the
    // worker was terminated, in which case its FS is already gone.
    if (isLive(ffmpeg)) {
      await deleteAll(ffmpeg, written);
      try { await ffmpeg.deleteFile(outFile); } catch { /* not created */ }
    }
  }
}

async function deleteAll(ffmpeg, names) {
  for (const name of names) {
    try { await ffmpeg.deleteFile(name); } catch { /* ignore */ }
  }
  names.clear();
}
