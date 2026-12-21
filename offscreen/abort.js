/**
 * abort.js — the one "cancelled" error every offscreen module throws, how to
 * recognise it, and how a rejection becomes the failure part of `hls.finished`.
 *
 * The message stays 'cancelled': isAbort matches it, and the service worker
 * only ever sees the `cancelled: true` flag and the text 'Cancelled'.
 */

/** The error thrown when a job is cancelled. */
export function abortError() {
  const e = new Error('cancelled');
  e.name = 'AbortError';
  return e;
}

/** True for an AbortError from fetch or ffmpeg, or one made by abortError(). */
export function isAbort(err) {
  return !!err && (err.name === 'AbortError' || err.message === 'cancelled');
}

/** Throw abortError() when `signal` has been aborted. */
export function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

/**
 * The failure fields of an `hls.finished` message for a rejected job. A job
 * whose signal was aborted counts as cancelled whatever error it died with.
 * @param {unknown} err
 * @param {AbortSignal} signal
 * @returns {{ok: false, cancelled: boolean, error: string}}
 */
export function failureOf(err, signal) {
  const cancelled = isAbort(err) || signal.aborted;
  return { ok: false, cancelled, error: cancelled ? 'Cancelled' : (err && err.message) || String(err) };
}
