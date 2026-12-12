/**
 * hls-downloader.js — HLS playlist + segment fetching with bounded
 * concurrency, per-segment retry, and cancellation.
 *
 * Segment bytes are handed to an `onSegment(index, bytes)` sink as they
 * arrive (in completion order, not playlist order); the caller decides where
 * they go (memory, ffmpeg FS…). Nothing here keeps a copy.
 */

'use strict';

import { parseM3U8 } from './m3u8-parser.js';

/** HTTP statuses worth retrying; other 4xx fail immediately. */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

class HttpError extends Error {
  constructor(status, what) {
    super(what + ' fetch failed: ' + status);
    this.status = status;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(abortError());
      }, { once: true });
    }
  });
}

function abortError() {
  const e = new Error('cancelled');
  e.name = 'AbortError';
  return e;
}

export function isAbort(err) {
  return !!err && (err.name === 'AbortError' || err.message === 'cancelled');
}

/**
 * fetch() → ArrayBuffer with retry + exponential backoff (500ms, 1s, 2s…).
 * Network errors and RETRYABLE_STATUS are retried; aborts never are.
 * @param {string} url
 * @param {RequestInit} init
 * @param {{retries?: number, what?: string, baseDelayMs?: number}} [opts]
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchBytes(url, init, opts = {}) {
  const { retries = 3, what = 'Request', baseDelayMs = 500 } = opts;
  const signal = init && init.signal;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw abortError();
    try {
      const resp = await fetch(url, init);
      if (resp.ok) return await resp.arrayBuffer();
      lastErr = new HttpError(resp.status, what);
      if (!RETRYABLE_STATUS.has(resp.status)) throw lastErr;
    } catch (err) {
      if (isAbort(err) || (signal && signal.aborted)) throw abortError();
      if (err instanceof HttpError && !RETRYABLE_STATUS.has(err.status)) throw err;
      lastErr = err;
    }
    if (attempt < retries) await sleep(baseDelayMs * 2 ** attempt, signal);
  }
  throw lastErr;
}

/**
 * Fetch + parse a media playlist. Rejects master and encrypted playlists.
 * @param {string} url
 * @param {AbortSignal} [signal]
 */
export async function fetchMediaPlaylist(url, signal) {
  const buf = await fetchBytes(url, { signal, credentials: 'omit' }, { what: 'Playlist' });
  const parsed = parseM3U8(new TextDecoder().decode(buf), url);
  if (parsed.kind === 'master') throw new Error('Caller must select variant first');
  if (parsed.encrypted) throw new Error('Encrypted HLS (AES-128) is not supported');
  return parsed;
}

/**
 * Download segments with N workers. The first fatal error aborts the other
 * workers (no wasted fetches) and is rethrown.
 *
 * @param {object} o
 * @param {Array<{url: string, byteRange?: {offset: number, length: number}}>} o.segments
 * @param {number} [o.concurrency]  1–16, default 4
 * @param {AbortSignal} [o.signal]  external cancellation
 * @param {(index: number, bytes: Uint8Array) => (void|Promise<void>)} o.onSegment
 * @param {(byteCount: number) => void} [o.onFetched]  called after each segment
 * @param {number} [o.retries]
 */
export async function downloadSegments({ segments, concurrency = 4, signal, onSegment, onFetched, retries = 3 }) {
  const total = segments.length;
  if (total === 0) return;

  // Internal controller: aborted by the external signal OR by our own failure.
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) throw abortError();
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  let nextIndex = 0;
  let firstError = null;

  const worker = async () => {
    while (nextIndex < total && !ctrl.signal.aborted) {
      const idx = nextIndex++;
      const seg = segments[idx];
      const headers = {};
      if (seg.byteRange) {
        const end = seg.byteRange.offset + seg.byteRange.length - 1;
        headers['Range'] = 'bytes=' + seg.byteRange.offset + '-' + end;
      }
      try {
        const buf = await fetchBytes(
          seg.url,
          { signal: ctrl.signal, credentials: 'omit', headers },
          { retries, what: 'Segment ' + idx },
        );
        const bytes = new Uint8Array(buf);
        const n = bytes.byteLength;
        await onSegment(idx, bytes);
        if (onFetched) onFetched(n);
      } catch (err) {
        if (!firstError && !isAbort(err)) firstError = err;
        ctrl.abort();
        return;
      }
    }
  };

  const n = Math.max(1, Math.min(concurrency | 0 || 4, 16));
  const workers = [];
  for (let w = 0; w < n; w++) workers.push(worker());
  try {
    await Promise.all(workers);
  } finally {
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }

  if (firstError) throw firstError;
  if (ctrl.signal.aborted || (signal && signal.aborted)) throw abortError();
}
