/**
 * job-file.js — file.download: fetch one direct file into a blob, or convert
 * it to MP3. Only the MP3 step needs ffmpeg; the router takes the ffmpeg lock
 * for MP3 requests only, so a plain file download never waits for it.
 */

import { throwIfAborted } from './abort.js';
import { readIntoBlob } from './blob-reader.js';
import { mp3Args, jobTag } from './job-request.js';
import { getFFmpeg, execAbortable, isLive, toBytes, removeFiles } from './ffmpeg-loader.js';
import { PROGRESS_THROTTLE_MS, ratioReporter, conversionError, sendProgress } from './messages.js';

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
      if (Date.now() - last < PROGRESS_THROTTLE_MS) return;
      last = Date.now();
      sendProgress(requestId, { done: 0, total, bytes });
    },
  });
  if (!mp3) return { blobUrl: URL.createObjectURL(blob), sizeBytes: blob.size };
  return convertToMp3(ffmpeg, requestId, blob, signal, mp3);
}

/** Inputs bigger than this don't fit ffmpeg.wasm's memory alongside the output. */
const MAX_CONVERT_BYTES = 1536 * 1024 * 1024;

/** Encode a downloaded file's audio to MP3 in ffmpeg's virtual FS. */
async function convertToMp3(ffmpeg, requestId, blob, signal, mp3) {
  sendProgress(requestId, { phase: 'muxing' });
  const tag = jobTag('f', requestId);
  const inFile = tag + '_in';
  const outFile = tag + '_out.mp3';
  try {
    await ffmpeg.writeFile(inFile, new Uint8Array(await blob.arrayBuffer()));
    try {
      await execAbortable(ffmpeg, ['-i', inFile, ...mp3Args(mp3), outFile], signal, ratioReporter(requestId));
    } catch (err) { throw conversionError(err); }
    await removeFiles(ffmpeg, [inFile]); // early free; the finally covers a failure
    const out = toBytes(await ffmpeg.readFile(outFile));
    throwIfAborted(signal);
    return { blobUrl: URL.createObjectURL(new Blob([out], { type: 'audio/mpeg' })), sizeBytes: out.byteLength };
  } finally {
    if (isLive(ffmpeg)) await removeFiles(ffmpeg, [inFile, outFile]);
  }
}

export { runFile };
