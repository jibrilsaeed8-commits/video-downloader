/**
 * download-controller.js — the download queue (downloads.js) wired to the
 * browser: chrome.downloads, notifications, the offscreen page, and the
 * poll that runs while jobs exist. Also turns a popup "download" request
 * into a queued job.
 */

import { createQueue, usesOffscreen } from './downloads.js';
import { createOffscreenAdapter } from './offscreen-client.js';
import { effectiveFilename } from './sources.js';
import { joinDownloadPath } from './filename-core.js';

const POLL_MS = 1000;
/** Every this many polls, ask the offscreen document which jobs it still runs. */
const OFFSCREEN_CHECK_TICKS = 5;

/** Hosts a job fetches from (its file, playlists or manifest). */
export function jobHosts(job) {
  const o = job.option || {};
  return [o.url, o.hlsVariantUrl, o.hlsAudioUrl, o.dashUrl].filter(Boolean).map((u) => {
    try { return new URL(u).hostname; } catch { return null; }
  });
}

/** The MP3 option at the user's audio quality (else the first MP3). */
function pickMp3Option(source, audioQuality) {
  const mp3 = source.options.filter((o) => o.mp3Kbps);
  return mp3.find((o) => String(o.mp3Kbps) === String(audioQuality)) || mp3[0] || null;
}

/**
 * @param {object} o
 * @param {object} o.session  chrome.storage.session
 * @param {() => Promise<object>} o.getSettings
 * @param {(tabId: number) => Promise<{sources: object[]}>} o.getTabState
 * @param {ReturnType<import('./offscreen-client.js').createOffscreenClient>} o.offscreenClient
 * @param {(job: object) => void} o.onJobChanged  tell open popups
 */
export function createDownloadController({ session, getSettings, getTabState, offscreenClient, onJobChanged }) {
  const { ensureOffscreen, maybeCloseOffscreen, checkOffscreenJobs } = offscreenClient;

  const queue = createQueue({
    storage: session,
    local: chrome.storage.local,
    downloads: {
      download: (o) => chrome.downloads.download(o),
      search: (q) => chrome.downloads.search(q),
      cancel: (id) => chrome.downloads.cancel(id),
    },
    notify(title, message, jobId, downloadId) {
      if (downloadId != null) session.set({ [`notif:${jobId}`]: downloadId });
      chrome.notifications.create(jobId, {
        type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message,
      });
    },
    offscreen: createOffscreenAdapter({ ensureOffscreen, getSettings }),
    getSettings,
    onChange(job) {
      onJobChanged(job);
      ensurePolling();
      if (usesOffscreen(job) && ['done', 'failed', 'cancelled'].includes(job.state)) maybeCloseOffscreen();
    },
  });

  let pollTimer = null;
  function ensurePolling() {
    if (pollTimer) return;
    let tick = 0;
    pollTimer = setInterval(async () => {
      const jobs = await queue.listActive();
      if (jobs.length === 0) {
        clearInterval(pollTimer);
        pollTimer = null;
        return;
      }
      if (await queue.hasPollable()) queue.pollDirect();
      if (++tick % OFFSCREEN_CHECK_TICKS === 0 && jobs.some(usesOffscreen)) checkOffscreenJobs().catch(() => {});
    }, POLL_MS);
  }

  /** notifications.onClicked: show the job's file. */
  async function handleNotificationClicked(jobId) {
    const key = `notif:${jobId}`;
    let downloadId = (await session.get(key))[key];
    if (downloadId == null) {
      const entry = (await queue.getHistory()).find((h) => h.id === jobId);
      downloadId = entry ? entry.downloadId : null;
    }
    if (downloadId != null) chrome.downloads.show(downloadId);
    chrome.notifications.clear(jobId);
    session.remove(key);
  }

  /** notifications.onClosed */
  function handleNotificationClosed(jobId) { session.remove(`notif:${jobId}`); }

  async function startDownload({ tabId, sourceId, optionId, mode, saveAs }) {
    const { sources } = await getTabState(tabId);
    const source = sources.find((s) => s.id === sourceId);
    if (!source) throw new Error('This video is no longer on the page — refresh the list.');
    if (source.locked) throw new Error('This video is locked by the site.');

    const settings = await getSettings();
    let option;
    if (mode === 'audio') {
      option = pickMp3Option(source, settings.audioQuality);
      if (!option) throw new Error('This video has no sound to save as MP3.');
    } else {
      option = source.options.find((o) => o.id === optionId) || source.options.find((o) => o.id === source.defaultOption);
      if (!option) throw new Error('No downloadable format.');
    }
    // An audio format picked in the list downloads as audio, from any button.
    if (option.group === 'audio') mode = 'audio';

    const job = await queue.enqueue({
      sourceId, tabId, option, mode: mode === 'audio' ? 'audio' : 'av',
      filename: joinDownloadPath(settings.folder, effectiveFilename(source, option, mode)),
      saveAs: saveAs === true ? true : settings.saveAs,
      meta: { name: source.customName || source.title, thumbnail: source.thumbnail || source.frame, site: source.site },
    });
    return { job };
  }

  return { queue, ensurePolling, startDownload, handleNotificationClicked, handleNotificationClosed };
}
