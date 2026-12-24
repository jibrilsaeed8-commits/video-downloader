/**
 * offscreen.js — ES module entry point for the offscreen document.
 *
 * Handles messages from the service worker:
 *   hls.download   — start a job: HLS, or DASH when dashUrl is set; the whole video,
 *                    only its audio (mode 'audio'), or an MP3 (mp3Kbps). Replies at
 *                    once with {ok, started}. The result arrives later as a separate
 *                    `hls.finished` message so no long-lived reply channel depends
 *                    on the SW staying alive for the whole download.
 *   hls.cancel     — abort an in-progress job (fetch or mux phase)
 *   hls.revoke     — release a finished blob URL once the browser saved it
 *   hls.status     — reply {ok, active: [requestId…]} (the SW fails jobs missing here)
 *   rec.start      — start recording a live HLS or DASH stream; replies at once, ends with hls.finished
 *   rec.stop       — save the recording's last part and end it
 *   file.download  — fetch one direct file into a blob (for servers that refuse
 *                    chrome.downloads without the site's Referer), or convert it
 *                    to MP3; reports through the same hls.progress / hls.finished
 *                    messages
 *   thumb.grab     — grab one preview frame of a file, HLS or DASH quality; replies
 *                    later with {ok, dataUrl}, plus the length and size when known
 *                    and busy when only ffmpeg could make the picture and a
 *                    download is using it. factsOnly: a file's length and size alone
 *
 * Sends to the service worker:
 *   hls.progress   — {requestId, done, total, bytes} | {requestId, phase, ratio?}
 *   hls.finished   — {requestId, ok, blobUrl?, sizeBytes?, error?, cancelled?}
 *   rec.progress   — {requestId, seconds, bytes, part}
 *   rec.part       — {requestId, part, blobUrl, sizeBytes, last} for each saved part
 */

import { failureOf } from './abort.js';
import { isFromServiceWorker } from './sender-check.js';
import { mp3Request, partLimits, recordingSource } from './job-request.js';
import { grabFrame } from './thumbnail.js';
import { withFfmpeg } from './ffmpeg-lock.js';
import { activeDownloads, recordings } from './registry.js';
import { finished } from './messages.js';
import { runFile } from './job-file.js';
import { runJob } from './job-stream.js';
import { startRecording } from './job-live.js';

// The background: a service worker in Chrome and Edge, an event page in Firefox.
const SW_URL = [chrome.runtime.getURL('background/service_worker.js'), chrome.runtime.getURL('background/background.html')];

/**
 * message type → handler(message, sendResponse). Every handler replies at once
 * and returns false, except thumb.grab, which replies later and returns true.
 * Jobs report their result through hls.finished, never through the reply.
 */
const HANDLERS = {
  'hls.download'(message, sendResponse) {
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
      .catch((err) => finished({ requestId, ...failureOf(err, ctrl.signal) }))
      .finally(() => activeDownloads.delete(requestId));

    sendResponse({ ok: true, started: true });
    return false;
  },

  'file.download'(message, sendResponse) {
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
      .catch((err) => finished({ requestId, ...failureOf(err, ctrl.signal) }))
      .finally(() => activeDownloads.delete(requestId));
    sendResponse({ ok: true, started: true });
    return false;
  },

  'thumb.grab'(message, sendResponse) {
    if (typeof message.url !== 'string' || !['file', 'hls', 'dash'].includes(message.kind)
      || (message.kind === 'dash' && typeof message.key !== 'string')) {
      sendResponse({ ok: false, dataUrl: null });
      return false;
    }
    grabFrame({
      kind: message.kind, url: message.url, key: message.key,
      factsOnly: message.factsOnly === true, skipIfBusy: message.skipIfBusy === true,
    }, () => activeDownloads.size === 0)
      .then((r) => sendResponse({ ok: true, ...r }));
    return true; // async
  },

  'rec.start'(message, sendResponse) {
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
  },

  'rec.stop'(message, sendResponse) {
    const r = recordings.get(message.requestId);
    if (r) r.rec.stop();
    sendResponse({ ok: true });
    return false;
  },

  'hls.cancel'(message, sendResponse) {
    const ctrl = activeDownloads.get(message.requestId)
      || (recordings.get(message.requestId) || {}).ctrl;
    if (ctrl) ctrl.abort();
    sendResponse({ ok: true });
    return false;
  },

  'hls.status'(message, sendResponse) {
    sendResponse({ ok: true, active: [...activeDownloads.keys(), ...recordings.keys()] });
    return false;
  },

  'hls.revoke'(message, sendResponse) {
    if (typeof message.blobUrl === 'string' && message.blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(message.blobUrl);
    }
    sendResponse({ ok: true });
    return false;
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isFromServiceWorker(sender, SW_URL, chrome.runtime.id)) return false;
  const { type } = message;
  if (!Object.hasOwn(HANDLERS, type)) return false;
  return HANDLERS[type](message, sendResponse);
});
