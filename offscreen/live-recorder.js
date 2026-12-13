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

import { takeNew, partFull, audioCutCount, refreshDelayMs, PART_SECONDS, PART_BYTES } from './live-track.js';

/** No new video piece for this long ends the recording. */
export const IDLE_MS = 60_000;
/** Progress at most this often. */
const PROGRESS_MS = 1000;

/**
 * A signal that aborts after `ms`, or when any of `parents` does. A request
 * that stalls (fetch has no timeout of its own) must not block Stop forever.
 * @param {AbortSignal|AbortSignal[]|null} parents
 * @param {number} ms
 * @returns {{signal: AbortSignal, clear(): void}}
 */
export function deadlineSignal(parents, ms) {
  const list = [].concat(parents || []).filter(Boolean);
  const ctrl = new AbortController();
  const onParent = () => ctrl.abort();
  const timer = setTimeout(() => ctrl.abort(), ms);
  for (const p of list) {
    if (p.aborted) ctrl.abort();
    else p.addEventListener('abort', onParent, { once: true });
  }
  return {
    signal: ctrl.signal,
    clear() {
      clearTimeout(timer);
      for (const p of list) p.removeEventListener('abort', onParent);
    },
  };
}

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
 * @param {(url: string, stopSignal: AbortSignal) => Promise<{segments: object[], targetDuration: number, live: boolean}>} o.fetchPlaylist
 * @param {(seg: object, stopSignal: AbortSignal) => Promise<ArrayBuffer|Uint8Array>} o.fetchPiece
 *   `stopSignal` aborts when stop() is called: an in-flight request may give up then
 * @param {(p: {video: Blob, audio: Blob|null, n: number}) => Promise<Blob>} o.joinPart
 * @param {(p: {seconds: number, bytes: number, part: number}) => void} [o.onProgress]
 * @param {(p: {part: number, blob: Blob, last: boolean}) => (void|Promise<void>)} o.onPart
 * @param {() => number} [o.now]
 * @param {(ms: number, signal: AbortSignal) => Promise<void>} o.sleep  resolves early (or rejects) on abort of `signal`
 * @param {AbortSignal} [o.signal]  cancel: stop at once, save nothing more
 * @param {number} [o.idleMs]
 * @param {number} [o.startWindow]  seconds of already-listed pieces the recording
 *   starts with (default START_WINDOW_SECONDS; Infinity: the whole window)
 * @returns {{stop(): void, done: Promise<{parts: number, bytes: number}>}}
 */
export function createRecorder(o) {
  const limits = o.limits || { seconds: PART_SECONDS, bytes: PART_BYTES };
  const now = o.now || Date.now;
  const idleMs = o.idleMs || IDLE_MS;
  const startWindow = o.startWindow;
  const track = (url) => url && {
    url, state: { lastSeq: null }, init: null, initKey: null, pieces: [], ended: false, lastNew: now(), missed: 0, target: 0,
    pos: 0, // media time (s since this track's first piece) where the next piece starts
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
      parsed = await o.fetchPlaylist(t.url, wake.signal);
    } catch (err) {
      if (aborted()) throw abortError();
      t.lastError = err;
      return; // a failed refresh: try again next round; idleMs ends a dead stream
    }
    t.target = parsed.targetDuration || t.target;
    const { fresh, missed } = takeNew(t.state, parsed.segments, startWindow);
    t.missed += missed;
    // Pieces that slid out of the window still took media time.
    if (missed) t.pos += missed * (t.target || (fresh[0] && fresh[0].duration) || 0);
    for (const seg of fresh) {
      const start = t.pos;
      t.pos += seg.duration || 0;
      if (stopping) { t.missed++; continue; } // after Stop: don't start more requests
      await useInit(t, seg.map, start);
      let bytes;
      try {
        bytes = await o.fetchPiece(seg, wake.signal);
      } catch {
        if (aborted()) throw abortError();
        t.missed++;
        continue;
      }
      const blob = new Blob([bytes]);
      t.pieces.push({ blob, start, duration: seg.duration || 0, bytes: blob.size });
      t.lastNew = now();
      totalBytes += blob.size;
      if (t === video) totalSeconds += seg.duration || 0;
    }
    if (!parsed.live) t.ended = true;
  }

  /**
   * Make `map` the track's init segment. When it changes (an ad break, a
   * restart), the pieces so far end their part: they play only with the old
   * init. When separate audio changes, the part ends at the audio's change
   * time: the video pieces before it go with the old audio, the rest wait for
   * the next part.
   */
  async function useInit(t, map, start) {
    const key = map ? map.url + '|' + JSON.stringify(map.byteRange || null) : null;
    if (!key || key === t.initKey) return;
    if (t.initKey && t === video && video.pieces.length) cut(video.pieces.length, start, false);
    if (t.initKey && t !== video && t.pieces.length) cut(audioCutCount(video.pieces, start), start, false);
    try {
      t.init = new Blob([await o.fetchPiece(map, wake.signal)]);
      t.initKey = key;
    } catch {
      if (aborted()) throw abortError();
    }
  }

  /**
   * Where the current part is full: `{count, end}` (video pieces, media time
   * the part ends at), or null when it isn't full yet. One pass over both tracks.
   */
  function fullCut() {
    let secs = 0;
    let bytes = 0;
    let ai = 0;
    for (let i = 0; i < video.pieces.length; i++) {
      const p = video.pieces[i];
      secs += p.duration;
      bytes += p.bytes;
      const end = p.start + p.duration;
      if (audio) {
        while (ai < audio.pieces.length && audio.pieces[ai].start + audio.pieces[ai].duration / 2 <= end + 1e-6) {
          bytes += audio.pieces[ai].bytes;
          ai++;
        }
      }
      if (partFull({ seconds: secs, bytes }, limits)) {
        // Separate audio must reach the cut time first, unless it ended or went quiet.
        const audioLate = audio && audio.pos < end - 1e-6 && !audio.ended && now() - audio.lastNew < idleMs;
        return audioLate ? null : { count: i + 1, end };
      }
    }
    return null;
  }

  /** Take a part's pieces out of the tracks and join it in the background. */
  function cut(videoCount, end, last) {
    const vPieces = video.pieces.splice(0, videoCount);
    const aPieces = audio ? audio.pieces.splice(0, last ? audio.pieces.length : audioCutCount(audio.pieces, end)) : [];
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
      for (let c = fullCut(); c; c = fullCut()) cut(c.count, c.end, false);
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
    if (partNo === 0) {
      const why = video.lastError && video.lastError.message;
      throw new Error('Nothing was recorded' + (why ? ': ' + why : ''));
    }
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
