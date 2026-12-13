/**
 * thumbnail.js — grab one preview frame of a video for cards that have no
 * site thumbnail. Returns a small JPEG data URL, or null when it can't.
 *
 * Files: the first few MB are fetched (the SW's Referer rule applies) and
 * decoded by a <video> element; a blob is same-origin, so the canvas isn't
 * tainted. HLS: the first segment (plus init segment) is decoded the same way
 * when it is fragmented MP4, else by ffmpeg (MPEG-TS) — only while ffmpeg is
 * free, so a preview never waits behind a download. DASH: the manifest's
 * smallest video quality, init piece + first piece (or the start of the file).
 */

import { fetchMediaPlaylist, downloadSegments } from './hls-downloader.js';
import { getFFmpeg, execAbortable, isLive, toBytes } from './ffmpeg-loader.js';
import { mpdSegments } from './mpd-parser.js';

/** Frame width in px; the card shows it at 88px (×2 for sharp screens). */
const WIDTH = 240;
const JPEG_QUALITY = 0.72;
/** Bytes of a file fetched for its frame (enough for the start of most MP4/WebM). */
const FILE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** Seek a little in, past black intro frames, but stay inside the fetched part. */
export function frameTime(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration / 10);
}

/** First `max` bytes of a URL (Range request; a server ignoring Range is cut off). */
async function readPrefix(url, max, signal) {
  const res = await fetch(url, { signal, credentials: 'include', headers: { Range: 'bytes=0-' + (max - 1) } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
  }
  reader.cancel().catch(() => {});
  return chunks;
}

function once(target, ok, bad, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      target.removeEventListener(ok, onOk);
      target.removeEventListener(bad, onBad);
      signal.removeEventListener('abort', onBad);
    };
    const onOk = () => { cleanup(); resolve(); };
    const onBad = () => { cleanup(); reject(new Error('no frame')); };
    target.addEventListener(ok, onOk);
    target.addEventListener(bad, onBad);
    signal.addEventListener('abort', onBad);
  });
}

/** Decode a frame from video bytes with a <video> element; null if it can't. */
async function frameFromBytes(parts, signal) {
  const src = URL.createObjectURL(new Blob(parts, { type: 'video/mp4' }));
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    const loaded = once(video, 'loadeddata', 'error', signal);
    video.src = src;
    await loaded;
    const t = frameTime(video.duration);
    if (t > 0) {
      const seeked = once(video, 'seeked', 'error', signal);
      video.currentTime = t;
      await seeked.catch(() => {}); // a failed seek still leaves the first frame
    }
    if (!video.videoWidth || !video.videoHeight) return null;
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = Math.max(1, Math.round(WIDTH * video.videoHeight / video.videoWidth));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } catch {
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(src);
  }
}

function dataUrlOf(bytes, type) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes], { type }));
  });
}

/** ffmpeg fallback for MPEG-TS segments. */
async function frameWithFfmpeg(parts) {
  const ffmpeg = await getFFmpeg();
  const inFile = 'thumb_in_' + Date.now();
  const outFile = inFile + '.jpg';
  try {
    await ffmpeg.writeFile(inFile, new Uint8Array(await new Blob(parts).arrayBuffer()));
    // No abort signal: aborting terminates the shared ffmpeg worker, which a
    // download may have started using meanwhile. One segment decodes quickly.
    await execAbortable(ffmpeg, ['-i', inFile, '-frames:v', '1', '-vf', 'scale=' + WIDTH + ':-2', '-q:v', '5', outFile]);
    return await dataUrlOf(toBytes(await ffmpeg.readFile(outFile)), 'image/jpeg');
  } catch {
    return null;
  } finally {
    if (isLive(ffmpeg)) {
      try { await ffmpeg.deleteFile(inFile); } catch { /* gone */ }
      try { await ffmpeg.deleteFile(outFile); } catch { /* not created */ }
    }
  }
}

async function hlsParts(url, signal) {
  const { segments } = await fetchMediaPlaylist(url, signal);
  const init = segments.find((s) => s.init);
  const first = segments.find((s) => !s.init);
  if (!first) throw new Error('no segments');
  const pick = init ? [init, first] : [first];
  const parts = [];
  await downloadSegments({ segments: pick, concurrency: 1, signal, onSegment: (i, data) => { parts[i] = data; } });
  return { parts, fmp4: Boolean(init) };
}

/** Bytes to decode for one DASH quality: its first pieces, or the start of its one file. */
async function dashParts(url, key, signal) {
  const res = await fetch(url, { signal, credentials: 'include' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const { segments, wholeFile } = mpdSegments(await res.text(), url, key);
  if (wholeFile) return readPrefix(segments[0].url, FILE_BYTES, signal);
  const pick = segments.slice(0, 2); // init + first piece (a list with no init: two pieces)
  const parts = [];
  await downloadSegments({ segments: pick, concurrency: 1, signal, onSegment: (i, data) => { parts[i] = data; } });
  return parts;
}

/**
 * @param {{kind: 'file'|'hls'|'dash', url: string, key?: string}} target
 * @param {() => boolean} ffmpegFree  true when no download is using ffmpeg
 * @returns {Promise<{dataUrl: string|null, busy?: boolean}>}
 */
export async function grabFrame(target, ffmpegFree) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    if (target.kind === 'file') {
      return { dataUrl: await frameFromBytes(await readPrefix(target.url, FILE_BYTES, ctrl.signal), ctrl.signal) };
    }
    const { parts, fmp4 } = target.kind === 'dash'
      ? { parts: await dashParts(target.url, target.key, ctrl.signal), fmp4: true }
      : await hlsParts(target.url, ctrl.signal);
    if (fmp4) {
      const dataUrl = await frameFromBytes(parts, ctrl.signal);
      if (dataUrl) return { dataUrl };
    }
    if (!ffmpegFree()) return { dataUrl: null, busy: true };
    return { dataUrl: await frameWithFfmpeg(parts) };
  } catch {
    return { dataUrl: null };
  } finally {
    clearTimeout(timer);
  }
}
