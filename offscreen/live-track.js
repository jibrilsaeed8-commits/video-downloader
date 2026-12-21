/**
 * live-track.js — pure decisions for recording a live HLS or DASH playlist: which
 * pieces of a refreshed playlist are new, when a part is full, where the
 * audio track cuts, and how often to refresh. No I/O here.
 */
/** A part is saved after this much media… */
export const PART_SECONDS = 1800;
/** …or once its pieces reach this many bytes, whichever comes first. */
export const PART_BYTES = 1024 ** 3;
/** A recording starts with up to this many seconds of already-listed pieces. */
export const START_WINDOW_SECONDS = 30;
/** Slack for float rounding when media times are compared. */
export const TIME_EPS = 1e-6;
/** The playlist is refreshed every half target duration, kept between these many seconds. */
const REFRESH_MIN_SECONDS = 1;
const REFRESH_MAX_SECONDS = 6;

/**
 * The pieces of a refreshed media playlist not taken before.
 * @param {{lastSeq: number|null}} state  mutated: the highest seq taken
 * @param {Array<{seq?: number, duration?: number, init?: boolean, url: string}>} segments
 * @param {number} [startWindow]
 * @returns {{fresh: object[], init: object|null, missed: number}}
 *   `fresh`: copies of the new pieces, each with `map`: the init segment it
 *   plays with (the last one listed before it), or null.
 *   `init`: the first fresh piece's init segment, or null.
 *   `missed`: pieces that slid out of the window before they were seen.
 */
export function takeNew(state, segments, startWindow = START_WINDOW_SECONDS) {
  const media = segments.filter((s) => !s.init);
  let fresh;
  let missed = 0;
  const newest = media.length ? media[media.length - 1].seq : null;
  // The numbering went back by more than a window: the stream restarted.
  // (A stale copy of the playlist is only a few pieces behind.)
  const restarted = state.lastSeq != null && newest != null && newest + media.length < state.lastSeq;
  if (restarted) {
    fresh = media;
  } else if (state.lastSeq == null) {
    let start = media.length;
    let secs = 0;
    while (start > 0) {
      const d = media[start - 1].duration || 0;
      if (start < media.length && secs + d > startWindow) break;
      secs += d;
      start--;
    }
    fresh = media.slice(start);
  } else {
    fresh = media.filter((s) => s.seq > state.lastSeq);
    if (fresh.length && fresh[0].seq > state.lastSeq + 1) missed = fresh[0].seq - state.lastSeq - 1;
  }
  if (!fresh.length) return { fresh, init: null, missed };
  state.lastSeq = fresh[fresh.length - 1].seq;
  const take = new Set(fresh);
  const out = [];
  let map = null;
  for (const s of segments) {
    if (s.init) map = s;
    else if (take.has(s)) out.push({ ...s, map });
  }
  return { fresh: out, init: out[0].map, missed };
}

/** True once a part holds PART_SECONDS of media or PART_BYTES of pieces. */
export function partFull(part, limits = { seconds: PART_SECONDS, bytes: PART_BYTES }) {
  return part.seconds >= limits.seconds || part.bytes >= limits.bytes;
}

/**
 * How many audio pieces go into a part whose video ends at media time `end`
 * (seconds since the recording's first piece): those that end by `end`, to
 * the nearest half piece. Measured from the recording's start, so rounding
 * never adds up from part to part.
 * @param {Array<{start: number, duration: number}>} pieces  oldest first
 */
export function audioCutCount(pieces, end) {
  let n = 0;
  while (n < pieces.length && pieces[n].start + pieces[n].duration / 2 <= end + TIME_EPS) n++;
  return n;
}

/** Refresh every half target duration, kept between REFRESH_MIN_SECONDS and REFRESH_MAX_SECONDS. */
export function refreshDelayMs(targetDuration) {
  const half = (Number(targetDuration) || 0) / 2;
  return Math.round(Math.min(REFRESH_MAX_SECONDS, Math.max(REFRESH_MIN_SECONDS, half)) * 1000);
}
