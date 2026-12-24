/**
 * thumbnail.js — grab one preview frame of a video for cards that have no
 * site thumbnail. Returns a small JPEG data URL, or null when it can't.
 *
 * Files: the first few MB are fetched (the SW's Referer rule applies) and
 * decoded by a <video> element; a blob is same-origin, so the canvas isn't
 * tainted. An MP4/MOV whose index comes after its media data (most camera
 * files) gets the index fetched from there and joined on (mov-head.js); a
 * codec the browser can't decode (ProRes, or H.264 in some Linux browsers)
 * goes to ffmpeg while it's free. The index also gives the length and size,
 * which can be asked for alone, with a much smaller read (fileFacts).
 * HLS: the first segment (plus init segment) is decoded the same way when it
 * is fragmented MP4, else by ffmpeg (MPEG-TS) — only while ffmpeg is
 * free, so a preview never waits behind a download. DASH: the manifest's
 * smallest video quality, init piece + first piece (or the start of the file).
 */

import { fetchMediaPlaylist, downloadSegments } from './hls-downloader.js';
import { getFFmpeg, execAbortable, isLive, toBytes } from './ffmpeg-loader.js';
import { mpdSegments } from './mpd-parser.js';
import { topBoxes, indexAfterMedia, moovIn, playableHead, movieInfo } from './mov-head.js';
import { rangeHeader, contentRangeStartsAt, readChunks, joinChunks, readCapped } from './http-helpers.js';

/** Frame width in px; the card shows it at 88px (×2 for sharp screens). */
const WIDTH = 240;
const JPEG_QUALITY = 0.72;
/** Bytes of a file fetched for its frame (enough for the start of most MP4/WebM). */
const FILE_BYTES = 4 * 1024 * 1024;
/** Most bytes read for an index that comes after the media data (hours of video fit). */
const INDEX_BYTES = 8 * 1024 * 1024;
/** Bytes read first when only a file's length and size are wanted. */
const FACTS_BYTES = 256 * 1024;
const TIMEOUT_MS = 20_000;
/** How far in ffmpeg looks for a frame when the length isn't known, in seconds. */
const FFMPEG_SEEK = 1;
/** A DASH frame comes from this many pieces: init + first piece (a list with no init: two pieces). */
const THUMB_PIECES = 2;

/** Seek a little in, past black intro frames, but stay inside the fetched part. */
function frameTime(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration / 10);
}

/** First `max` bytes of a URL (Range request; a server ignoring Range is cut off). */
async function readPrefix(url, max, signal) {
  const res = await fetch(url, { signal, credentials: 'include', headers: { Range: rangeHeader(0, max) } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return readCapped(res, max);
}

/** Up to `max` bytes of a URL from `start`; null when the server doesn't send that range. */
async function readRange(url, start, max, signal) {
  const res = await fetch(url, { signal, credentials: 'include', headers: { Range: rangeHeader(start, max) } });
  if (res.status !== 206 || !contentRangeStartsAt(res.headers.get('content-range'), start)) {
    res.body?.cancel().catch(() => {});
    return null;
  }
  return joinChunks(await readChunks(res, max));
}

/** Start of a file, made decodable when its index comes after the media data. */
async function fileHead(url, signal) {
  const head = await readPrefix(url, FILE_BYTES, signal);
  const where = indexAfterMedia(head);
  if (!where) return head;
  const tail = await readRange(url, where.after, INDEX_BYTES, signal).catch(() => null);
  const moov = tail && moovIn(tail);
  return moov ? playableHead(head, where.mdatAt, where.mdatHeader, moov) : head;
}

/** Length and size from a file's index, reading as little of the file as it can; null when unknown. */
async function fileFacts(url, signal) {
  const head = await readPrefix(url, FACTS_BYTES, signal);
  const info = movieInfo(head);
  if (info) return info;
  const cut = topBoxes(head).find((b) => b.type === 'moov'); // starts in `head`, ends after it
  if (cut) {
    const end = cut.at + cut.size;
    return end <= INDEX_BYTES ? movieInfo(await readPrefix(url, end, signal)) : null;
  }
  const where = indexAfterMedia(head);
  const tail = where && await readRange(url, where.after, INDEX_BYTES, signal);
  return tail ? movieInfo(tail) : null;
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

/**
 * Decode a frame from video bytes with a <video> element; null if it can't.
 * @returns {Promise<{dataUrl: string, width: number, height: number}|null>}
 */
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
    return { dataUrl: canvas.toDataURL('image/jpeg', JPEG_QUALITY), width: video.videoWidth, height: video.videoHeight };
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

/**
 * ffmpeg fallback: MPEG-TS segments, and codecs the <video> element can't decode.
 * @param {Uint8Array[]} parts
 * @param {number|null} [duration]  the video's length in seconds, when known
 */
async function frameWithFfmpeg(parts, duration) {
  const ffmpeg = await getFFmpeg();
  const inFile = 'thumb_in_' + Date.now();
  const outFile = inFile + '.jpg';
  // No abort signal: aborting terminates the shared ffmpeg worker, which a
  // download may have started using meanwhile. One segment decodes quickly.
  const frameAt = async (seek) => {
    await execAbortable(ffmpeg, [...seek, '-i', inFile, '-frames:v', '1', '-vf', 'scale=' + WIDTH + ':-2', '-q:v', '5', outFile]);
    return dataUrlOf(toBytes(await ffmpeg.readFile(outFile)), 'image/jpeg');
  };
  try {
    await ffmpeg.writeFile(inFile, new Uint8Array(await new Blob(parts).arrayBuffer()));
    const t = duration > 0 ? frameTime(duration) : FFMPEG_SEEK;
    try {
      return await frameAt(['-ss', String(t)]);
    } catch {
      return await frameAt([]); // the fetched part ends before `t`: take the first frame
    }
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
export async function dashParts(url, key, signal) {
  const res = await fetch(url, { signal, credentials: 'include' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const { segments, wholeFile } = mpdSegments(await res.text(), url, key);
  if (wholeFile) return [await readPrefix(segments[0].url, FILE_BYTES, signal)];
  const pick = segments.slice(0, THUMB_PIECES);
  const parts = [];
  await downloadSegments({ segments: pick, concurrency: 1, signal, onSegment: (i, data) => { parts[i] = data; } });
  return parts;
}

/**
 * @param {{kind: 'file'|'hls'|'dash', url: string, key?: string, factsOnly?: boolean, skipIfBusy?: boolean}} target
 *        factsOnly: a file's length and size, no picture;
 *        skipIfBusy: fetch nothing while ffmpeg is in use (a retry after `busy`)
 * @param {() => boolean} ffmpegFree  true when no download is using ffmpeg
 * @returns {Promise<{dataUrl: string|null, duration?: number|null, width?: number|null, height?: number|null, busy?: boolean}>}
 *          width/height: the video's size, as decoded by a <video> element or
 *          named in the file's index; duration: from the index. Both are given
 *          with no picture too. busy: only ffmpeg can make the picture, and a
 *          download is using it
 */
export async function grabFrame(target, ffmpegFree) {
  if (target.skipIfBusy && !ffmpegFree()) return { dataUrl: null, busy: true };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    if (target.kind === 'file' && target.factsOnly) {
      return { ...await fileFacts(target.url, ctrl.signal), dataUrl: null };
    }
    if (target.kind === 'file') {
      const head = await fileHead(target.url, ctrl.signal);
      // The index also gives the duration and size, for a file the page's own
      // player couldn't open (ProRes in Firefox), even when no picture can be
      // made now. The decoded frame's size wins.
      const info = movieInfo(head) || { duration: null, width: null, height: null };
      const frame = await frameFromBytes([head], ctrl.signal);
      if (frame) return { ...info, ...frame };
      if (!ffmpegFree()) return { ...info, dataUrl: null, busy: true };
      return { ...info, dataUrl: await frameWithFfmpeg([head], info.duration) };
    }
    const { parts, fmp4 } = target.kind === 'dash'
      ? { parts: await dashParts(target.url, target.key, ctrl.signal), fmp4: true }
      : await hlsParts(target.url, ctrl.signal);
    if (fmp4) {
      const frame = await frameFromBytes(parts, ctrl.signal);
      if (frame) return frame;
    }
    if (!ffmpegFree()) return { dataUrl: null, busy: true };
    return { dataUrl: await frameWithFfmpeg(parts) };
  } catch {
    return { dataUrl: null };
  } finally {
    clearTimeout(timer);
  }
}
