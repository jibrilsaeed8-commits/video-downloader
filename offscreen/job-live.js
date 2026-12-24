/**
 * job-live.js — rec.start: record a live HLS or DASH stream into parts. Each
 * part's join takes the ffmpeg lock on its own, so downloads can run between
 * parts.
 */

import { parseM3U8 } from './m3u8-parser.js';
import { fetchBytes } from './hls-downloader.js';
import { rangeHeader } from './http-helpers.js';
import { throwIfAborted, failureOf } from './abort.js';
import { mpdLiveSegments } from './mpd-parser.js';
import { outputFor } from './job-output.js';
import { mp3Args, jobTag } from './job-request.js';
import { getFFmpeg, execAbortable, isLive, toBytes, removeFiles } from './ffmpeg-loader.js';
import { withFfmpeg } from './ffmpeg-lock.js';
import { createRecorder, deadlineSignal } from './live-recorder.js';
import { recordings } from './registry.js';
import { finished } from './messages.js';

/** A live DASH manifest is fetched again once older than its minimumUpdatePeriod, kept between these (seconds). */
const DASH_MANIFEST_MIN_AGE_S = 1;
const DASH_MANIFEST_MAX_AGE_S = 10;
/** The manifest age used until it names a minimumUpdatePeriod (seconds). */
const DASH_MANIFEST_DEFAULT_AGE_S = 2;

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
 * again once it is older than its minimumUpdatePeriod (kept between DASH_MANIFEST_MIN_AGE_S and DASH_MANIFEST_MAX_AGE_S).
 */
function dashPlaylists(mpdUrl, signal) {
  let text = null;
  let at = 0;
  let maxAge = DASH_MANIFEST_DEFAULT_AGE_S * 1000;
  return async (key, stopSignal) => {
    if (!text || Date.now() - at >= maxAge) {
      text = await fetchLiveText(mpdUrl, [signal, stopSignal], 'Manifest');
      at = Date.now();
    }
    const parsed = mpdLiveSegments(text, mpdUrl, key);
    maxAge = Math.min(DASH_MANIFEST_MAX_AGE_S, Math.max(DASH_MANIFEST_MIN_AGE_S, parsed.updateSeconds || DASH_MANIFEST_DEFAULT_AGE_S)) * 1000;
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
      if (seg.byteRange) headers['Range'] = rangeHeader(seg.byteRange.offset, seg.byteRange.length);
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
    .catch((err) => finished({ requestId, ...failureOf(err, signal) }))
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
  throwIfAborted(signal);
  const tag = jobTag('r', requestId) + '_' + n;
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
      else await removeFiles(ffmpeg, blobs.map((b) => dir + '/' + b.name));
      try { await ffmpeg.deleteDir(dir); } catch { /* gone */ }
      await removeFiles(ffmpeg, [out]);
    }
  }
}

export { startRecording };
