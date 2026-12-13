/**
 * ffmpeg-lock.js — one holder of ffmpeg.wasm at a time.
 *
 * A stream download keeps its pieces in ffmpeg's memory for its whole run,
 * and a live recording's part join writes up to about 1 GB there. Run side by
 * side they run out of memory, and cancelling one (which terminates the
 * worker) would wipe the other's files. Each takes this lock for as long as
 * it uses ffmpeg's memory; the others wait their turn, first come first served.
 */
'use strict';

let tail = Promise.resolve();

/**
 * Run `fn` once every earlier holder has finished.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withFfmpeg(fn) {
  const run = tail.then(() => fn());
  tail = run.catch(() => {});
  return run;
}
