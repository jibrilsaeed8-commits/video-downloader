/**
 * offscreen.js — ES module entry point for the offscreen document.
 *
 * Handles messages from the service worker:
 *   hls.probe      — fetch + parse playlist, return kind/variants/encrypted
 *   hls.download   — start a job (HLS, or DASH when dashUrl is set); replies at once with {ok, started}. The
 *                    result arrives later as a separate `hls.finished` message
 *                    so no long-lived reply channel depends on the SW staying
 *                    alive for the whole download.
 *   hls.cancel     — abort an in-progress job (fetch or mux phase)
 *   hls.revoke     — release a finished blob URL once the browser saved it
 *   hls.status     — reply {ok, active: [requestId…]} (the SW fails jobs missing here)
 *   rec.start      — start recording a live HLS or DASH stream; replies at once, ends with hls.finished
 *   rec.stop       — save the recording's last part and end it
 *   file.download  — fetch one direct file into a blob (for servers that refuse
 *                    chrome.downloads without the site's Referer); reports
 *                    through the same hls.progress / hls.finished messages
 *
 * Sends to the service worker:
 *   hls.progress   — {requestId, done, total, bytes} | {requestId, phase}
 *   hls.finished   — {requestId, ok, blobUrl?, sizeBytes?, error?, cancelled?}
 *   rec.progress   — {requestId, seconds, bytes, part}
 *   rec.part       — {requestId, part, blobUrl, sizeBytes, last} for each saved part
 */

'use strict';

import { parseM3U8 } from './m3u8-parser.js';
import { fetchMediaPlaylist, downloadSegments, isAbort, fetchBytes } from './hls-downloader.js';
import { mpdSegments, mpdLiveSegments, splitRanges } from './mpd-parser.js';
import { isFromServiceWorker } from './sender-check.js';
import { readIntoBlob } from './blob-reader.js';
import { outputFor } from './job-output.js';
import { getFFmpeg, execAbortable, isLive, toBytes } from './ffmpeg-loader.js';
import { grabFrame } from './thumbnail.js';
import { withFfmpeg } from './ffmpeg-lock.js';
import { createRecorder, deadlineSignal } from './live-recorder.js';

/** @type {Map<string, AbortController>} requestId → controller */
const activeDownloads = new Map();
/** @type {Map<string, {ctrl: AbortController, rec: {stop(): void}}>} live recordings */
const recordings = new Map();

// The background: a service worker in Chrome and Edge, an event page in Firefox.
const SW_URL = [chrome.runtime.getURL('background/service_worker.js'), chrome.runtime.getURL('background/background.html')];

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isFromServiceWorker(sender, SW_URL, chrome.runtime.id)) return false;
  const { type } = message;

  if (type === 'hls.probe') {
    handleProbe(message.url)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // async
  }

  if (type === 'hls.download') {
    const { requestId, mediaPlaylistUrl, audioPlaylistUrl, concurrency } = message;
    const mode = message.mode === 'audio' ? 'audio' : 'av';
    const mp3 = mp3Request(message);
    if (activeDownloads.has(requestId)) {
      sendResponse({ ok: false, error: 'duplicate requestId' });
      return false;
    }
    const ctrl = new AbortController();
    activeDownloads.set(requestId, ctrl);

    const dash = typeof message.dashUrl === 'string'
      ? { url: message.dashUrl, video: message.dashVideo || null, audio: message.dashAudio || null, container: message.container || null }
      : null;
    // The pieces sit in ffmpeg's memory for the whole job: hold the ffmpeg lock throughout.
    withFfmpeg(() => runJob(requestId, mediaPlaylistUrl, audioPlaylistUrl, concurrency, ctrl.signal, mp3 ? 'audio' : mode, mp3, dash))
      .then((result) => finished({ requestId, ok: true, ...result }))
      .catch((err) => {
        const cancelled = isAbort(err) || ctrl.signal.aborted;
        finished({
          requestId,
          ok: false,
          cancelled,
          error: cancelled ? 'Cancelled' : (err && err.message) || String(err),
        });
      })
      .finally(() => activeDownloads.delete(requestId));

    sendResponse({ ok: true, started: true });
    return false;
  }

  if (type === 'file.download') {
    const { requestId, url } = message;
    if (activeDownloads.has(requestId) || typeof url !== 'string') {
      sendResponse({ ok: false, error: 'bad file.download request' });
      return false;
    }
    const ctrl = new AbortController();
    activeDownloads.set(requestId, ctrl);
    const fileMp3 = mp3Request(message);
    (fileMp3 ? withFfmpeg(() => runFile(requestId, url, ctrl.signal, fileMp3)) : runFile(requestId, url, ctrl.signal, null))
      .then((result) => finished({ requestId, ok: true, ...result }))
      .catch((err) => {
        const cancelled = isAbort(err) || ctrl.signal.aborted;
        finished({ requestId, ok: false, cancelled, error: cancelled ? 'Cancelled' : (err && err.message) || String(err) });
      })
      .finally(() => activeDownloads.delete(requestId));
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (type === 'thumb.grab') {
    if (typeof message.url !== 'string' || !['file', 'hls', 'dash'].includes(message.kind)
      || (message.kind === 'dash' && typeof message.key !== 'string')) {
      sendResponse({ ok: false, dataUrl: null });
      return false;
    }
    grabFrame({ kind: message.kind, url: message.url, key: message.key }, () => activeDownloads.size === 0)
      .then((r) => sendResponse({ ok: true, ...r }));
    return true; // async
  }

  if (type === 'rec.start') {
    const { requestId } = message;
    const src = recordingSource(message);
    if (typeof requestId !== 'string' || !src
      || activeDownloads.has(requestId) || recordings.has(requestId)) {
      sendResponse({ ok: false, error: 'bad rec.start request' });
      return false;
    }
    startRecording(requestId, src, {
      limits: partLimits(message.limits),
      mp3: mp3Request(message),
      audioOnly: message.audioOnly === true,
      container: typeof message.container === 'string' ? message.container : null,
      fromStart: message.fromStart === true,
    });
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (type === 'rec.stop') {
    const r = recordings.get(message.requestId);
    if (r) r.rec.stop();
    sendResponse({ ok: true });
    return false;
  }

  if (type === 'hls.cancel') {
    const ctrl = activeDownloads.get(message.requestId)
      || (recordings.get(message.requestId) || {}).ctrl;
    if (ctrl) ctrl.abort();
    sendResponse({ ok: true });
    return false;
  }

  if (type === 'hls.status') {
    sendResponse({ ok: true, active: [...activeDownloads.keys(), ...recordings.keys()] });
    return false;
  }

  if (type === 'hls.revoke') {
    if (typeof message.blobUrl === 'string' && message.blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(message.blobUrl);
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

/** `{kbps, title}` when the request asks for an MP3, else null. */
function mp3Request(message) {
  const kbps = Number(message.mp3Kbps);
  if (![320, 192, 128].includes(kbps)) return null;
  return { kbps, title: typeof message.title === 'string' ? message.title : '' };
}

/** ffmpeg arguments that encode the input's first audio track to MP3. */
function mp3Args(mp3) {
  const args = ['-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', mp3.kbps + 'k'];
  if (mp3.title) args.push('-metadata', 'title=' + mp3.title);
  return args;
}

/** Send conversion progress at most every FILE_PROGRESS_MS. */
function ratioReporter(requestId) {
  let last = 0;
  return (ratio) => {
    if (Date.now() - last < FILE_PROGRESS_MS) return;
    last = Date.now();
    chrome.runtime.sendMessage({ type: 'hls.progress', requestId, phase: 'muxing', ratio }).catch(() => {});
  };
}

/** ffmpeg failing to find an audio track is the usual reason a conversion fails. */
function conversionError(err) {
  if (isAbort(err)) return err;
  return new Error('Couldn\u2019t convert to MP3 \u2014 this video may have no sound.');
}

function finished(msg) {
  chrome.runtime.sendMessage({ type: 'hls.finished', ...msg }).catch(() => {
    // SW unreachable: nobody can save this blob, so free it.
    if (msg.blobUrl) URL.revokeObjectURL(msg.blobUrl);
  });
}

// ============================================================
// file.download
// ============================================================

/** Progress messages at most this often. */
const FILE_PROGRESS_MS = 500;

/**
 * Fetch a whole file into a blob. The service worker's declarativeNetRequest
 * rule adds the site's Referer to this request (it can't reach chrome.downloads).
 * @returns {Promise<{blobUrl: string, sizeBytes: number}>}
 */
async function runFile(requestId, url, signal, mp3 = null) {
  // Load ffmpeg before the download, so a missing vendor file fails fast.
  const ffmpeg = mp3 ? await getFFmpeg() : null;
  const res = await fetch(url, { signal, credentials: 'include' });
  if (!res.ok) throw new Error('Server refused the file (HTTP ' + res.status + ')');
  const total = Number(res.headers.get('content-length')) || 0;
  if (mp3 && total > MAX_CONVERT_BYTES) throw new Error('This file is too big to convert to MP3 in the browser.');
  let last = 0;
  // Folded into a disk-backed Blob as it arrives; an MP3 source stops at the limit.
  const blob = await readIntoBlob(res.body.getReader(), {
    type: res.headers.get('content-type') || 'application/octet-stream',
    maxBytes: mp3 ? MAX_CONVERT_BYTES : 0,
    onBytes: (bytes) => {
      if (Date.now() - last < FILE_PROGRESS_MS) return;
      last = Date.now();
      chrome.runtime.sendMessage({ type: 'hls.progress', requestId, done: 0, total, bytes }).catch(() => {});
    },
  });
  if (!mp3) return { blobUrl: URL.createObjectURL(blob), sizeBytes: blob.size };
  return convertToMp3(ffmpeg, requestId, blob, signal, mp3);
}

/** Inputs bigger than this don't fit ffmpeg.wasm's memory alongside the output. */
const MAX_CONVERT_BYTES = 1536 * 1024 * 1024;

/** Encode a downloaded file's audio to MP3 in ffmpeg's virtual FS. */
async function convertToMp3(ffmpeg, requestId, blob, signal, mp3) {
  chrome.runtime.sendMessage({ type: 'hls.progress', requestId, phase: 'muxing' }).catch(() => {});
  const tag = 'f' + requestId.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  const inFile = tag + '_in';
  const outFile = tag + '_out.mp3';
  try {
    await ffmpeg.writeFile(inFile, new Uint8Array(await blob.arrayBuffer()));
    try {
      await execAbortable(ffmpeg, ['-i', inFile, ...mp3Args(mp3), outFile], signal, ratioReporter(requestId));
    } catch (err) { throw conversionError(err); }
    try { await ffmpeg.deleteFile(inFile); } catch { /* ignore */ }
    const out = toBytes(await ffmpeg.readFile(outFile));
    if (signal.aborted) throw new Error('cancelled');
    return { blobUrl: URL.createObjectURL(new Blob([out], { type: 'audio/mpeg' })), sizeBytes: out.byteLength };
  } finally {
    if (isLive(ffmpeg)) {
      try { await ffmpeg.deleteFile(inFile); } catch { /* gone */ }
      try { await ffmpeg.deleteFile(outFile); } catch { /* not created */ }
    }
  }
}

// ============================================================
// hls.probe
// ============================================================

/**
 * Fetch and parse an HLS playlist URL.
 * @param {string} url
 * @returns {Promise<object>}
 */
async function handleProbe(url) {
  const resp = await fetch(url, { credentials: 'omit' });
  if (!resp.ok) throw new Error('Playlist fetch failed: ' + resp.status);
  const text = await resp.text();
  const parsed = parseM3U8(text, url);

  if (parsed.kind === 'master') {
    return { kind: 'master', variants: parsed.variants };
  }
  return {
    kind: 'media',
    encrypted: parsed.encrypted,
    totalDuration: parsed.totalDuration,
    targetDuration: parsed.targetDuration,
  };
}

// ============================================================
// hls.download job
// ============================================================

/**
 * Download the video (and optional separate audio) playlist and mux to MP4.
 *
 * Memory: each segment is written straight into ffmpeg's virtual FS as it
 * arrives (writeFile transfers the buffer, so JS keeps no copy). ffmpeg reads
 * the parts through the `concat:` protocol, which is a byte-level join, so
 * it works for both MPEG-TS and fMP4 (init segment first). Inputs are deleted
 * before the output is read back.
 *
 * @param {string} requestId
 * @param {string} videoUrl
 * @param {string|null} audioUrl
 * @param {number} concurrency
 * @param {AbortSignal} signal
 * @param {'av'|'audio'} [mode]  'audio': only the audio, as .m4a — from the
 *   separate audio rendition when there is one, else stripped from the variant
 * @param {{kbps: number, title: string}|null} [mp3]  encode the audio to MP3 (mode 'audio')
 * @param {{url: string, video: string|null, audio: string|null, container: string|null}|null} [dash]
 *   a DASH quality: the tracks are representation keys of this .mpd, not playlist URLs
 * @returns {Promise<{blobUrl: string, sizeBytes: number}>}
 */
async function runJob(requestId, videoUrl, audioUrl, concurrency, signal, mode = 'av', mp3 = null, dash = null) {
  const progress = (extra) => {
    chrome.runtime.sendMessage({ type: 'hls.progress', requestId, ...extra })
      .catch(() => { /* SW asleep / popup closed */ });
  };

  // Load ffmpeg first: fail fast if vendor files are missing, before
  // spending minutes downloading.
  const ffmpeg = await getFFmpeg();
  if (signal.aborted) throw new Error('cancelled');

  const tag = 'j' + requestId.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  const audioOnly = mode === 'audio';
  // HLS: playlist URLs. DASH: representation keys of one manifest.
  const video = dash ? dash.video : videoUrl;
  const audio = dash ? dash.audio : audioUrl;
  const tracks = audioOnly
    ? [{ name: 'a', ref: audio || video }]
    : [{ name: 'v', ref: video }];
  if (!audioOnly && audio) tracks.push({ name: 'a', ref: audio });
  if (tracks.some((t) => !t.ref)) throw new Error('Nothing to download for this quality');

  const mpdText = dash
    ? new TextDecoder().decode(await fetchBytes(dash.url, { signal, credentials: 'omit' }, { what: 'Manifest' }))
    : null;
  for (const t of tracks) {
    t.segments = dash
      ? await dashTrackSegments(dash.url, mpdText, t.ref, signal)
      : (await fetchMediaPlaylist(t.ref, signal)).segments;
    if (t.segments.length === 0) throw new Error('Playlist has no segments');
    t.files = t.segments.map((_, i) => tag + '_' + t.name + '_' + String(i).padStart(5, '0'));
  }

  const total = tracks.reduce((n, t) => n + t.segments.length, 0);
  const written = new Set();
  const output = outputFor({ tag, audioOnly, mp3, container: dash && dash.container, dash: Boolean(dash) });
  const outFile = output.file;
  let done = 0;
  let bytes = 0;

  try {
    for (const t of tracks) {
      await downloadSegments({
        segments: t.segments,
        concurrency: concurrency || 4,
        signal,
        onSegment: async (idx, data) => {
          await ffmpeg.writeFile(t.files[idx], data);
          written.add(t.files[idx]);
        },
        onFetched: (n) => {
          done++;
          bytes += n;
          progress({ done, total, bytes });
        },
      });
    }

    progress({ phase: 'muxing' });

    const args = [];
    for (const t of tracks) args.push('-i', 'concat:' + t.files.join('|'));
    if (mp3) {
      args.push(...mp3Args(mp3), outFile);
    } else {
      if (audioOnly) {
        args.push('-vn', '-c:a', 'copy');
      } else {
        if (tracks.length > 1) args.push('-map', '0:v:0?', '-map', '1:a:0');
        args.push('-c', 'copy');
      }
      if (output.adtsToAsc) args.push('-bsf:a', 'aac_adtstoasc');
      args.push(outFile);
    }

    if (mp3) {
      try { await execAbortable(ffmpeg, args, signal, ratioReporter(requestId)); }
      catch (err) { throw conversionError(err); }
    } else {
      await execAbortable(ffmpeg, args, signal);
    }

    // Free inputs before reading the output back (lower peak memory).
    await deleteAll(ffmpeg, written);
    const out = toBytes(await ffmpeg.readFile(outFile));
    try { await ffmpeg.deleteFile(outFile); } catch { /* ignore */ }
    if (signal.aborted) throw new Error('cancelled');

    const blobUrl = URL.createObjectURL(new Blob([out], { type: output.type }));
    return { blobUrl, sizeBytes: out.byteLength };
  } finally {
    // On failure/cancel, clean up whatever reached the FS — unless the
    // worker was terminated, in which case its FS is already gone.
    if (isLive(ffmpeg)) {
      await deleteAll(ffmpeg, written);
      try { await ffmpeg.deleteFile(outFile); } catch { /* not created */ }
    }
  }
}

/** Total size of a file from a one-byte Range request's Content-Range, or null. */
async function remoteSize(url, signal) {
  try {
    const resp = await fetch(url, { signal, credentials: 'omit', headers: { Range: 'bytes=0-0' } });
    const range = resp.headers.get('content-range'); // "bytes 0-0/12345"
    if (resp.body) resp.body.cancel().catch(() => {});
    const m = range && /\/(\d+)\s*$/.exec(range);
    return m ? Number(m[1]) : null;
  } catch (err) {
    if (signal.aborted) throw err;
    return null;
  }
}

/**
 * The pieces of one DASH quality, init first. A one-file quality (SegmentBase)
 * is fetched in 4 MB ranges when its size is known — progress and retries per
 * piece — else as one piece.
 */
async function dashTrackSegments(mpdUrl, mpdText, key, signal) {
  const { segments, wholeFile } = mpdSegments(mpdText, mpdUrl, key);
  if (!wholeFile) return segments;
  const size = await remoteSize(segments[0].url, signal);
  return size ? splitRanges(segments[0].url, size) : segments;
}

async function deleteAll(ffmpeg, names) {
  for (const name of names) {
    try { await ffmpeg.deleteFile(name); } catch { /* ignore */ }
  }
  names.clear();
}

// ============================================================
// rec.start — live recording
// ============================================================

/** Part limits from the service worker (lowered only by the e2e tests), else the defaults. */
function partLimits(l) {
  if (!l || typeof l !== 'object') return undefined;
  const seconds = Number(l.seconds);
  const bytes = Number(l.bytes);
  if (!(seconds > 0) && !(bytes > 0)) return undefined;
  return { seconds: seconds > 0 ? seconds : Infinity, bytes: bytes > 0 ? bytes : Infinity };
}

/** A live playlist request that takes longer than this is given up (and retried next round). */
const PLAYLIST_DEADLINE_MS = 15_000;
/** A live piece that takes longer than this is given up (counted as missed). */
const PIECE_DEADLINE_MS = 30_000;

/** Wait `ms`, or less when `wake` aborts. */
function wakeableSleep(ms, wake) {
  return new Promise((resolve) => {
    if (wake && wake.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    if (wake) wake.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

/**
 * What a rec.start message records: `{dash: false, video, audio}` (HLS
 * playlist URLs) or `{dash: true, url, video, audio}` (the manifest and its
 * quality keys). An MP3 recording takes one track only. Null when malformed.
 */
function recordingSource(message) {
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const one = Boolean(mp3Request(message));
  if (str(message.dashUrl)) {
    const v = str(message.dashVideo);
    const a = str(message.dashAudio);
    if (!v && !a) return null;
    return { dash: true, url: message.dashUrl, video: v || a, audio: v && !one ? a : null };
  }
  if (!str(message.videoUrl)) return null;
  return { dash: false, video: message.videoUrl, audio: one ? null : str(message.audioUrl) };
}

/** Fetch a live playlist or manifest as text, given up after PLAYLIST_DEADLINE_MS. */
async function fetchLiveText(url, signals, what) {
  const d = deadlineSignal(signals, PLAYLIST_DEADLINE_MS);
  try {
    const buf = await fetchBytes(url, { signal: d.signal, credentials: 'omit', cache: 'no-store' }, { what, retries: 1 });
    return new TextDecoder().decode(buf);
  } finally { d.clear(); }
}

/**
 * A live DASH "playlist" per quality key. Both tracks read one manifest, fetched
 * again once it is older than its minimumUpdatePeriod (kept between 1 and 10 s).
 */
function dashPlaylists(mpdUrl, signal) {
  let text = null;
  let at = 0;
  let maxAge = 2000;
  return async (key, stopSignal) => {
    if (!text || Date.now() - at >= maxAge) {
      text = await fetchLiveText(mpdUrl, [signal, stopSignal], 'Manifest');
      at = Date.now();
    }
    const parsed = mpdLiveSegments(text, mpdUrl, key);
    maxAge = Math.min(10, Math.max(1, parsed.updateSeconds || 2)) * 1000;
    return parsed;
  };
}

function startRecording(requestId, src, { limits, mp3, audioOnly, container, fromStart }) {
  const ctrl = new AbortController();
  const { signal } = ctrl;
  const send = (msg) => chrome.runtime.sendMessage({ requestId, ...msg });
  const output = (tag) => outputFor({ tag, audioOnly: audioOnly || Boolean(mp3), mp3, container, dash: src.dash });
  const rec = createRecorder({
    videoUrl: src.video, audioUrl: src.audio, limits, signal,
    startWindow: fromStart ? Infinity : undefined,
    sleep: wakeableSleep,
    fetchPlaylist: src.dash ? dashPlaylists(src.url, signal) : async (url, stopSignal) => {
      const parsed = parseM3U8(await fetchLiveText(url, [signal, stopSignal], 'Playlist'), url);
      if (parsed.kind !== 'media') throw new Error('not a media playlist');
      return parsed;
    },
    async fetchPiece(seg, stopSignal) {
      const headers = {};
      if (seg.byteRange) headers['Range'] = 'bytes=' + seg.byteRange.offset + '-' + (seg.byteRange.offset + seg.byteRange.length - 1);
      // Stop doesn't cut a piece short: only the deadline and cancel do.
      const d = deadlineSignal(signal, PIECE_DEADLINE_MS);
      try {
        return await fetchBytes(seg.url, { signal: d.signal, credentials: 'omit', headers }, { what: 'Segment', retries: 2 });
      } finally { d.clear(); }
    },
    joinPart: ({ video, audio, n }) => withFfmpeg(() => joinLivePart(requestId, video, audio, n, signal, output, mp3)),
    onProgress: (p) => { send({ type: 'rec.progress', ...p }).catch(() => {}); },
    onPart({ part, blob, last }) {
      const blobUrl = URL.createObjectURL(blob);
      send({ type: 'rec.part', part, blobUrl, sizeBytes: blob.size, last })
        .catch(() => URL.revokeObjectURL(blobUrl));
    },
  });
  recordings.set(requestId, { ctrl, rec });
  rec.done
    .then((r) => finished({ requestId, ok: true, sizeBytes: r.bytes }))
    .catch((err) => {
      const cancelled = isAbort(err) || signal.aborted;
      finished({ requestId, ok: false, cancelled, error: cancelled ? 'Cancelled' : (err && err.message) || String(err) });
    })
    .finally(() => recordings.delete(requestId));
}

/**
 * Join one part's main track (and separate audio) into the output file: the
 * option's container, or an MP3. The track blobs are mounted read-only
 * (WORKERFS), so only the output takes ffmpeg memory; builds without WORKERFS
 * copy them in instead. Run under the ffmpeg lock.
 */
async function joinLivePart(requestId, video, audio, n, signal, output, mp3) {
  const ffmpeg = await getFFmpeg();
  if (signal.aborted) throw new Error('cancelled');
  const tag = 'r' + requestId.replace(/[^a-z0-9]/gi, '').slice(0, 8) + '_' + n;
  const dir = '/' + tag;
  const { file: out, type, adtsToAsc } = output(tag);
  const blobs = [{ name: 'v', data: video }];
  if (audio) blobs.push({ name: 'a', data: audio });
  let mounted = false;
  await ffmpeg.createDir(dir);
  try {
    try {
      await ffmpeg.mount('WORKERFS', { blobs }, dir);
      mounted = true;
    } catch {
      for (const b of blobs) await ffmpeg.writeFile(dir + '/' + b.name, new Uint8Array(await b.data.arrayBuffer()));
    }
    // -copyts + make_zero: the part starts at 0:00 and audio keeps its offset to the video.
    const args = ['-copyts', '-i', dir + '/v'];
    if (audio) args.push('-i', dir + '/a', '-map', '0:v:0?', '-map', '1:a:0');
    if (mp3) args.push(...mp3Args(mp3));
    else {
      args.push('-c', 'copy');
      if (adtsToAsc) args.push('-bsf:a', 'aac_adtstoasc');
    }
    args.push('-avoid_negative_ts', 'make_zero', out);
    await execAbortable(ffmpeg, args, signal);
    const bytes = toBytes(await ffmpeg.readFile(out));
    return new Blob([bytes], { type });
  } finally {
    if (isLive(ffmpeg)) {
      if (mounted) { try { await ffmpeg.unmount(dir); } catch { /* gone */ } }
      else for (const b of blobs) { try { await ffmpeg.deleteFile(dir + '/' + b.name); } catch { /* not written */ } }
      try { await ffmpeg.deleteDir(dir); } catch { /* gone */ }
      try { await ffmpeg.deleteFile(out); } catch { /* not created */ }
    }
  }
}
