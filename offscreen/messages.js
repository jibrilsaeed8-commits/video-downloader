/**
 * messages.js — what running jobs send to the service worker: progress, the
 * final hls.finished message, and the failure text of an MP3 conversion.
 */

import { isAbort } from './abort.js';

/** Progress messages for a file download or an MP3 conversion go out at most this often. */
const PROGRESS_THROTTLE_MS = 500;

/** Send conversion progress at most every PROGRESS_THROTTLE_MS. */
function ratioReporter(requestId) {
  let last = 0;
  return (ratio) => {
    if (Date.now() - last < PROGRESS_THROTTLE_MS) return;
    last = Date.now();
    sendProgress(requestId, { phase: 'muxing', ratio });
  };
}

/** ffmpeg failing to find an audio track is the usual reason a conversion fails. */
function conversionError(err) {
  if (isAbort(err)) return err;
  return new Error('Couldn\u2019t convert to MP3 \u2014 this video may have no sound.');
}

/** Report job progress to the service worker; nobody minds if it is asleep or the popup is closed. */
function sendProgress(requestId, extra) {
  chrome.runtime.sendMessage({ type: 'hls.progress', requestId, ...extra }).catch(() => {});
}

function finished(msg) {
  chrome.runtime.sendMessage({ type: 'hls.finished', ...msg }).catch(() => {
    // SW unreachable: nobody can save this blob, so free it.
    if (msg.blobUrl) URL.revokeObjectURL(msg.blobUrl);
  });
}

export { PROGRESS_THROTTLE_MS, ratioReporter, conversionError, sendProgress, finished };
