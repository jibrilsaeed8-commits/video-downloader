/**
 * job-stream.js — hls.download: download an HLS or DASH quality's pieces into
 * ffmpeg's memory and join them into one file (or an MP3). The router holds the
 * ffmpeg lock for the whole job.
 */

import { fetchMediaPlaylist, downloadSegments, fetchBytes, DEFAULT_CONCURRENCY } from './hls-downloader.js';
import { throwIfAborted } from './abort.js';
import { rangeHeader, contentRangeTotal } from './http-helpers.js';
import { mpdSegments, splitRanges } from './mpd-parser.js';
import { outputFor } from './job-output.js';
import { mp3Args, jobTag } from './job-request.js';
import { getFFmpeg, execAbortable, isLive, toBytes, removeFiles } from './ffmpeg-loader.js';
import { ratioReporter, conversionError, sendProgress } from './messages.js';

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
  // Load ffmpeg first: fail fast if vendor files are missing, before
  // spending minutes downloading.
  const ffmpeg = await getFFmpeg();
  throwIfAborted(signal);

  const tag = jobTag('j', requestId);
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
        concurrency: concurrency || DEFAULT_CONCURRENCY,
        signal,
        onSegment: async (idx, data) => {
          await ffmpeg.writeFile(t.files[idx], data);
          written.add(t.files[idx]);
        },
        onFetched: (n) => {
          done++;
          bytes += n;
          sendProgress(requestId, { done, total, bytes });
        },
      });
    }

    sendProgress(requestId, { phase: 'muxing' });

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
    await removeFiles(ffmpeg, written);
    written.clear();
    const out = toBytes(await ffmpeg.readFile(outFile));
    await removeFiles(ffmpeg, [outFile]);
    throwIfAborted(signal);

    const blobUrl = URL.createObjectURL(new Blob([out], { type: output.type }));
    return { blobUrl, sizeBytes: out.byteLength };
  } finally {
    // On failure/cancel, clean up whatever reached the FS — unless the
    // worker was terminated, in which case its FS is already gone.
    if (isLive(ffmpeg)) await removeFiles(ffmpeg, [...written, outFile]);
  }
}

/** Total size of a file from a one-byte Range request's Content-Range, or null. */
async function remoteSize(url, signal) {
  try {
    const resp = await fetch(url, { signal, credentials: 'omit', headers: { Range: rangeHeader(0, 1) } });
    const range = resp.headers.get('content-range'); // "bytes 0-0/12345"
    if (resp.body) resp.body.cancel().catch(() => {});
    return contentRangeTotal(range);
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

export { runJob };
