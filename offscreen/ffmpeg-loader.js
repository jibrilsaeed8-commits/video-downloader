/**
 * ffmpeg-loader.js — lazy-load ffmpeg.wasm from vendored UMD files.
 *
 * Requires that vendor/ffmpeg/ffmpeg.js was loaded in the parent HTML page
 * before this module runs, which sets window.FFmpegWASM.
 */

'use strict';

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
 * Mux a concatenated TS byte stream into an MP4 container using ffmpeg.wasm.
 * @param {Uint8Array} tsBytes
 * @returns {Promise<Uint8Array>}
 */
export async function muxTsToMp4(tsBytes) {
  const ffmpeg = await getFFmpeg();

  await ffmpeg.writeFile('input.ts', tsBytes);

  let data;
  try {
    await ffmpeg.exec([
      '-i', 'input.ts',
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      'output.mp4',
    ]);
    data = await ffmpeg.readFile('output.mp4');
  } finally {
    // Always clean up FS entries, even on failure, so the next mux can proceed
    try { await ffmpeg.deleteFile('input.ts'); } catch { /* ignore */ }
    try { await ffmpeg.deleteFile('output.mp4'); } catch { /* ignore */ }
  }

  // readFile returns Uint8Array or FileData — normalise to Uint8Array
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data.buffer ?? data);
}
