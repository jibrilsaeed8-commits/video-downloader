/**
 * ffmpeg-loader.js — lazy-load ffmpeg.wasm from vendored UMD files.
 *
 * Requires that vendor/ffmpeg/ffmpeg.js was loaded in the parent HTML page
 * before this module runs, which sets window.FFmpegWASM.
 */

import { throwIfAborted } from './abort.js';

/** @type {import('@ffmpeg/ffmpeg').FFmpeg | null} */
let _instance = null;

/**
 * In-flight loading promise — shared by concurrent callers to avoid creating
 * multiple FFmpeg instances (TOCTOU race between the _instance null-check and
 * the async .load() call).
 * @type {Promise<import('@ffmpeg/ffmpeg').FFmpeg>|null}
 */
let _loading = null;

/**
 * Return (or create) the singleton FFmpeg instance.
 * Concurrent callers share the same in-flight promise so only one .load() is
 * ever called, mirroring the ensureOffscreen pattern in the service worker.
 * @returns {Promise<import('@ffmpeg/ffmpeg').FFmpeg>}
 */
export async function getFFmpeg() {
  if (_instance) return _instance;
  if (_loading) return _loading;

  _loading = (async () => {
    if (typeof window === 'undefined' || !window.FFmpegWASM) {
      throw new Error('ffmpeg.wasm not vendored — see vendor/ffmpeg/README.md');
    }

    const { FFmpeg } = window.FFmpegWASM;
    const ffmpeg = new FFmpeg();

    // Resolve vendor URLs via chrome.runtime so the extension's CSP allows them
    const coreURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js');
    const wasmURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm');
    const workerURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.worker.js');

    // The single-threaded core (0.12.x) ships no separate worker file; only the
    // multithreaded core does. Probe for it and pass workerURL only when present
    // so load() doesn't fail trying to fetch a 404 in single-threaded builds.
    const loadOpts = { coreURL, wasmURL };
    try {
      const probe = await fetch(workerURL, { method: 'HEAD' });
      if (probe.ok) loadOpts.workerURL = workerURL;
    } catch { /* no worker file — single-threaded build, omit workerURL */ }

    await ffmpeg.load(loadOpts);

    _instance = ffmpeg;
    return ffmpeg;
  })().finally(() => { _loading = null; });

  return _loading;
}

/**
 * Kill the ffmpeg worker (stops a running exec immediately). The next
 * getFFmpeg() call loads a fresh instance.
 */
function terminateFFmpeg() {
  const inst = _instance;
  _instance = null;
  if (inst) {
    try { inst.terminate(); } catch { /* already gone */ }
  }
}

/**
 * Run an ffmpeg command, terminating the worker if `signal` aborts mid-run
 * (ffmpeg.exec's own signal only rejects the promise; the worker keeps going).
 * @param {import('@ffmpeg/ffmpeg').FFmpeg} ffmpeg
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 * @param {(ratio: number) => void} [onProgress]  ffmpeg's own 0–1 estimate
 */
export async function execAbortable(ffmpeg, args, signal, onProgress) {
  throwIfAborted(signal);
  const onAbort = () => terminateFFmpeg();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const onFfProgress = ({ progress }) => {
    if (typeof progress === 'number' && progress > 0 && progress <= 1) onProgress(progress);
  };
  if (onProgress && ffmpeg.on) ffmpeg.on('progress', onFfProgress);
  try {
    const code = await ffmpeg.exec(args);
    throwIfAborted(signal);
    if (code !== 0) throw new Error('ffmpeg exited with code ' + code);
  } catch (err) {
    throwIfAborted(signal);
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    if (onProgress && ffmpeg.off) ffmpeg.off('progress', onFfProgress);
  }
}

/**
 * Delete files from ffmpeg's virtual FS, skipping any that are missing. Call it
 * only while isLive(ffmpeg): a terminated worker's FS is gone.
 * @param {import('@ffmpeg/ffmpeg').FFmpeg} ffmpeg
 * @param {Iterable<string>} names
 */
export async function removeFiles(ffmpeg, names) {
  for (const name of names) {
    try { await ffmpeg.deleteFile(name); } catch { /* gone, or never written */ }
  }
}

/** True while `inst` is still the live instance (not terminated). */
export function isLive(inst) {
  return inst != null && inst === _instance;
}

/** Normalise readFile output to Uint8Array. */
export function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data.buffer ?? data);
}
