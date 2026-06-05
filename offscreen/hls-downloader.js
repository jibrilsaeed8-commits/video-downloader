/**
 * hls-downloader.js — HLS segment fetcher with concurrency + cancellation.
 */

'use strict';

import { parseM3U8 } from './m3u8-parser.js';

/**
 * Manages downloading all segments of an HLS media playlist in order,
 * using a bounded concurrency pool.
 */
export class HlsDownload {
  /**
   * @param {object} opts
   * @param {string}   opts.playlistUrl   — URL of the media (or master) playlist
   * @param {number}   [opts.concurrency] — max simultaneous fetches (default 4)
   * @param {function} [opts.onProgress]  — called with {done, total, bytes}
   * @param {AbortSignal} [opts.signal]   — external cancellation signal
   */
  constructor({ playlistUrl, concurrency = 4, onProgress = null, signal = null }) {
    this._playlistUrl = playlistUrl;
    this._concurrency = Math.max(1, Math.min(concurrency, 16));
    this._onProgress = onProgress;
    this._signal = signal;
  }

  /**
   * Fetch all segments and return a single concatenated Uint8Array.
   * @returns {Promise<Uint8Array>}
   */
  async start() {
    // Fetch + parse the media playlist
    const playlistResp = await fetch(this._playlistUrl, {
      signal: this._signal,
      credentials: 'omit',
    });
    if (!playlistResp.ok) {
      throw new Error('Playlist fetch failed: ' + playlistResp.status);
    }
    const playlistText = await playlistResp.text();
    const parsed = parseM3U8(playlistText, this._playlistUrl);

    if (parsed.kind === 'master') {
      throw new Error('Caller must select variant first');
    }

    if (parsed.encrypted) {
      throw new Error('Encrypted HLS (AES-128) is not supported');
    }

    const segments = parsed.segments;
    const total = segments.length;
    if (total === 0) {
      return new Uint8Array(0);
    }

    // Pre-allocate result slots (preserves order regardless of fetch completion order)
    /** @type {Uint8Array[]} */
    const results = new Array(total);
    let done = 0;
    let totalBytes = 0;

    // Concurrency pool — a queue-draining approach
    let nextIndex = 0;

    const fetchSegment = async () => {
      while (nextIndex < total) {
        const idx = nextIndex++;
        const seg = segments[idx];

        if (this._signal && this._signal.aborted) {
          throw new Error('cancelled');
        }

        const headers = {};
        if (seg.byteRange) {
          const end = seg.byteRange.offset + seg.byteRange.length - 1;
          headers['Range'] = 'bytes=' + seg.byteRange.offset + '-' + end;
        }

        const resp = await fetch(seg.url, {
          signal: this._signal,
          credentials: 'omit',
          headers,
        });

        if (!resp.ok) {
          throw new Error('Segment ' + idx + ' fetch failed: ' + resp.status);
        }

        const buf = await resp.arrayBuffer();
        results[idx] = new Uint8Array(buf);
        done++;
        totalBytes += results[idx].byteLength;

        if (this._onProgress) {
          this._onProgress({ done, total, bytes: totalBytes });
        }
      }
    };

    // Launch N concurrent workers
    const workers = [];
    for (let w = 0; w < this._concurrency; w++) {
      workers.push(fetchSegment());
    }
    await Promise.all(workers);

    // Concatenate all segments in order
    return this._concat(results);
  }

  /**
   * Concatenate an array of Uint8Arrays into a single buffer.
   * @param {Uint8Array[]} arrays
   * @returns {Uint8Array}
   */
  _concat(arrays) {
    let total = 0;
    for (const a of arrays) total += a.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const a of arrays) {
      out.set(a, offset);
      offset += a.byteLength;
    }
    return out;
  }
}
