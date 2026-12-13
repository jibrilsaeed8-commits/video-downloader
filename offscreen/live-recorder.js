/**
 * live-recorder.js — record a live HLS stream into MP4 parts.
 *
 * Polls the video playlist (and the separate audio playlist, if any), keeps
 * every new piece as a Blob (Chrome moves large blobs to disk), and every
 * PART_SECONDS / PART_BYTES joins that stretch into one part through
 * `joinPart`, which the caller runs in ffmpeg. Pieces keep arriving while a
 * part joins. Ends, saving the last part, on stop(), when the playlist gains
 * ENDLIST, or when the video gets no new piece for `idleMs`.
 *
 * All I/O comes in as functions so the loop runs in node tests.
 */
'use strict';

import { takeNew, partFull, audioCutIndex, refreshDelayMs, PART_SECONDS, PART_BYTES } from './live-track.js';

/** No new video piece for this long ends the recording. */
export const IDLE_MS = 60_000;
/** Progress at most this often. */
const PROGRESS_MS = 1000;

function abortError() {
  const e = new Error('cancelled');
  e.name = 'AbortError';
  return e;
}

/**
 * @param {object} o
 * @param {string} o.videoUrl
 * @param {string|null} [o.audioUrl]
 * @param {{seconds: number, bytes: number}} [o.limits]
 * @param {(url: string) => Promise<{segments: object[], targetDuration: number, live: boolean}>} o.fetchPlaylist
 * @param {(seg: object) => Promise<ArrayBuffer|Uint8Array>} o.fetchPiece
 * @param {(p: {video: Blob, audio: Blob|null, n: number}) => Promise<Blob>} o.joinPart
 * @param {(p: {seconds: number, bytes: number, part: number}) => void} [o.onProgress]
 * @param {(p: {part: number, blob: Blob, last: boolean}) => (void|Promise<void>)} o.onPart
 * @param {() => number} [o.now]
 * @param {(ms: number, signal: AbortSignal) => Promise<void>} o.sleep  resolves early (or rejects) on abort of `signal`
 * @param {AbortSignal} [o.signal]  cancel: stop at once, save nothing more
 * @param {number} [o.idleMs]
 * @returns {{stop(): void, done: Promise<{parts: number, bytes: number}>}}
 */
export function createRecorder(o) {
  const limits = o.limits || { seconds: PART_SECONDS, bytes: PART_BYTES };
  const now = o.now || Date.now;
  const idleMs = o.idleMs || IDLE_MS;
  const track = (url) => url && {
    url, state: { lastSeq: null }, init: null, pieces: [], ended: false, lastNew: now(), missed: 0, target: 0,
  };
  const video = track(o.videoUrl);
  const audio = track(o.audioUrl || null);
  const tracks = audio ? [video, audio] : [video];

  let stopping = false;
  const wake = new AbortController(); // stop() cuts the current sleep short
  let partNo = 0;
  let totalBytes = 0;
  let totalSeconds = 0;
  let lastProgress = -Infinity;
  let joins = Promise.resolve();
  let joinError = null;

  const aborted = () => o.signal && o.signal.aborted;

  async function refresh(t) {
    let parsed;
    try {
      parsed = await o.fetchPlaylist(t.url);
    } catch (err) {
      if (aborted()) throw abortError();
      return; // a failed refresh: try again next round; idleMs ends a dead stream
    }
    t.target = parsed.targetDuration || t.target;
    const { fresh, init, missed } = takeNew(t.state, parsed.segments);
    t.missed += missed;
    if (init && !t.init) {
      try { t.init = new Blob([await o.fetchPiece(init)]); } catch { if (aborted()) throw abortError(); }
    }
    for (const seg of fresh) {
      let bytes;
      try {
        bytes = await o.fetchPiece(seg);
      } catch {
        if (aborted()) throw abortError();
        t.missed++;
        continue;
      }
      const blob = new Blob([bytes]);
      t.pieces.push({ blob, duration: seg.duration || 0, bytes: blob.size });
      t.lastNew = now();
      totalBytes += blob.size;
      if (t === video) totalSeconds += seg.duration || 0;
    }
    if (!parsed.live) t.ended = true;
  }

  /** Video pieces in a part cut at the limit, or null when the part isn't full yet. */
  function fullCut() {
    let secs = 0;
    let bytes = 0;
    for (let i = 0; i < video.pieces.length; i++) {
      secs += video.pieces[i].duration;
      bytes += video.pieces[i].bytes;
      const aBytes = audio ? audio.pieces.slice(0, audioCutIndex(audio.pieces.map((p) => p.duration), secs))
        .reduce((n, p) => n + p.bytes, 0) : 0;
      if (partFull({ seconds: secs, bytes: bytes + aBytes }, limits)) {
        // Separate audio must reach the cut time first (or have ended).
        const aSecs = audio ? audio.pieces.reduce((n, p) => n + p.duration, 0) : Infinity;
        if (audio && aSecs < secs - 1e-6 && !audio.ended) return null;
        return { count: i + 1, seconds: secs };
      }
    }
    return null;
  }

  /** Take a part's pieces out of the tracks and join it in the background. */
  function cut(videoCount, seconds, last) {
    const vPieces = video.pieces.splice(0, videoCount);
    const aPieces = audio
      ? audio.pieces.splice(0, last ? audio.pieces.length : audioCutIndex(audio.pieces.map((p) => p.duration), seconds))
      : [];
    if (!vPieces.length) return;
    const n = ++partNo;
    const vBlob = new Blob([...(video.init ? [video.init] : []), ...vPieces.map((p) => p.blob)]);
    const aBlob = audio ? new Blob([...(audio.init ? [audio.init] : []), ...aPieces.map((p) => p.blob)]) : null;
    joins = joins.then(async () => {
      if (joinError || aborted()) return;
      try {
        const blob = await o.joinPart({ video: vBlob, audio: aBlob, n });
        if (aborted()) return;
        await o.onPart({ part: n, blob, last });
      } catch (err) {
        joinError = joinError || err;
      }
    });
  }

  function progress(force) {
    if (!o.onProgress) return;
    const t = now();
    if (!force && t - lastProgress < PROGRESS_MS) return;
    lastProgress = t;
    o.onProgress({ seconds: totalSeconds, bytes: totalBytes, part: partNo + 1 });
  }

  async function run() {
    for (;;) {
      if (aborted()) throw abortError();
      for (const t of tracks) await refresh(t);
      if (aborted()) throw abortError();
      for (let c = fullCut(); c; c = fullCut()) cut(c.count, c.seconds, false);
      progress(false);
      if (joinError) throw joinError;
      if (stopping || video.ended || now() - video.lastNew >= idleMs) break;
      try {
        await o.sleep(refreshDelayMs(video.target), wake.signal);
      } catch { /* woken by stop() */ }
    }
    progress(true);
    cut(video.pieces.length, Infinity, true);
    await joins;
    if (aborted()) throw abortError();
    if (joinError) throw joinError;
    if (partNo === 0) throw new Error('Nothing was recorded');
    return { parts: partNo, bytes: totalBytes };
  }

  const done = run().catch(async (err) => {
    await joins;
    throw aborted() ? abortError() : err;
  });
  if (o.signal) o.signal.addEventListener('abort', () => wake.abort(), { once: true });
  return {
    stop() {
      stopping = true;
      wake.abort();
    },
    done,
  };
}
