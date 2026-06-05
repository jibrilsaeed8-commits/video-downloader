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
 * Return (or create) the singleton FFmpeg instance.
 * @returns {Promise<import('@ffmpeg/ffmpeg').FFmpeg>}
 */
export async function getFFmpeg() {
  if (_instance) return _instance;

  if (typeof window === 'undefined' || !window.FFmpegWASM) {
    throw new Error('ffmpeg.wasm not vendored — see vendor/ffmpeg/README.md');
  }

  const { FFmpeg } = window.FFmpegWASM;
  const ffmpeg = new FFmpeg();

  // Resolve vendor URLs via chrome.runtime so the extension's CSP allows them
  const coreURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js');
  const wasmURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm');
  const workerURL = chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.worker.js');

  await ffmpeg.load({ coreURL, wasmURL, workerURL });

  _instance = ffmpeg;
  return _instance;
}

/**
 * Mux a concatenated TS byte stream into an MP4 container using ffmpeg.wasm.
 * @param {Uint8Array} tsBytes
 * @returns {Promise<Uint8Array>}
 */
export async function muxTsToMp4(tsBytes) {
  const ffmpeg = await getFFmpeg();

  await ffmpeg.writeFile('input.ts', tsBytes);

  await ffmpeg.exec([
    '-i', 'input.ts',
    '-c', 'copy',
    '-bsf:a', 'aac_adtstoasc',
    'output.mp4',
  ]);

  const data = await ffmpeg.readFile('output.mp4');

  // Clean up FS
  try { await ffmpeg.deleteFile('input.ts'); } catch { /* ignore */ }
  try { await ffmpeg.deleteFile('output.mp4'); } catch { /* ignore */ }

  // readFile returns Uint8Array or FileData — normalise to Uint8Array
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data.buffer ?? data);
}
