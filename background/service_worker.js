/**
 * service_worker.js — capture intake, per-tab card state, the download queue
 * and the popup connection.
 *
 *   captures (webRequest + content scripts)
 *     → per-tab captures (+ page meta, renames, hidden, HLS/DASH probe cache)
 *     → buildSources()  → cards        → ui-hub → popup
 *   popup requests → download queue (downloads.js) → chrome.downloads / offscreen
 *
 * Everything that must survive the SW being stopped lives in
 * chrome.storage.session; `ready` restores it before any handler reads state.
 *
 * This file only builds the parts and adds the listeners:
 *   tab-state.js            per-tab captures, meta, names, hidden, probe cache
 *   capture-intake.js       captures in: network sniffer, content scripts, probes
 *   preview-frames.js       frames for cards with no thumbnail
 *   badge.js                the toolbar badge
 *   offscreen-client.js     opening/closing the offscreen page, its job adapter
 *   download-controller.js  the queue wired to chrome.downloads and notifications
 *   popup-api.js            popup requests
 *   messages.js             who may send what; routes messages and the 'ui' port
 *   settings-cache.js       the settings, read once
 *
 * Every listener is added here, synchronously, while the module first runs:
 * an MV3 service worker (or Firefox event page) woken by an event only
 * delivers it to listeners added by then.
 */

import { createHub } from './ui-hub.js';
import { onSettingsChanged } from './settings.js';
import { createSettingsCache } from './settings-cache.js';
import { createTabState } from './tab-state.js';
import { createOffscreenClient } from './offscreen-client.js';
import { createPreviewFrames } from './preview-frames.js';
import { createBadge } from './badge.js';
import { createRefererRules } from './referer.js';
import { createCaptureIntake } from './capture-intake.js';
import { createDownloadController, jobHosts } from './download-controller.js';
import { createPopupHandlers } from './popup-api.js';
import { createMessageRouter } from './messages.js';
import { createYtdlp } from './ytdlp.js';
import { createSubtitles } from './subtitles.js';

// =============================================================================
// Parts, in dependency order. The queue is built last of the core parts but
// several parts need it: they read `queue` only when called, never here.
// =============================================================================

const session = chrome.storage.session;

const settingsCache = createSettingsCache();
const { getSettings } = settingsCache;

const tabState = createTabState({ session, getSettings, onChange: tabChanged });
const { getTabState, whenReady } = tabState;

const offscreenClient = createOffscreenClient({ getQueue: () => queue });

// Preview frames for cards with no site thumbnail (grabbed in the offscreen doc).
const { requestFrames, forgetTried: forgetTriedFrames } = createPreviewFrames({
  ensureOffscreen: offscreenClient.ensureOffscreen,
  maybeCloseOffscreen: offscreenClient.maybeCloseOffscreen,
  findCapture: tabState.findCapture,
  persist: tabState.persistCaptures,
  onChange: tabChanged,
});

// Only tabs with an open popup get frames grabbed for their cards.
async function getTabStateAndRequestFrames(tabId) {
  const state = await getTabState(tabId);
  requestFrames(tabId, state.sources);
  return state;
}

const hub = createHub({
  getTabState: getTabStateAndRequestFrames,
  listJobs: () => queue.listActive(),
});

const badge = createBadge({ getTabState });

/** Something about a tab's cards changed: refresh open popups and the badge. */
function tabChanged(tabId) {
  hub.tabChanged(tabId);
  badge.refresh(tabId);
}

// CDNs that refuse requests without the site's Referer (HTTP 412/403) get
// it on the extension's own requests; see referer.js.
// A host a running download uses keeps its rule until the download ends.
const referers = createRefererRules(chrome.declarativeNetRequest, {
  isBusy: async (host) => (await queue.listActive()).some((job) => jobHosts(job).includes(host)),
});

const intake = createCaptureIntake({ tabState, referers, onChange: tabChanged });

const downloads = createDownloadController({
  session, getSettings, getTabState, offscreenClient, onJobChanged: (job) => hub.jobChanged(job),
});
const { queue } = downloads;

function clearTab(tabId) {
  tabState.forgetTab(tabId, { keepEmptyCaptures: true });
  forgetTriedFrames(); // reloaded pages get their frames again
  tabChanged(tabId);
}

const popupHandlers = createPopupHandlers({
  tabState,
  queue,
  probe: intake.probe,
  requestFrames,
  startDownload: downloads.startDownload,
  clearTab,
  onChange: tabChanged,
  settingsCache,
  subtitles: createSubtitles({
    getTabState: tabState.getTabState, getSettings, referers,
    download: (o) => chrome.downloads.download(o),
    // Firefox refuses data: downloads but has blob URLs here; a Chrome service worker has no blob URLs.
    toUrl: (text, format) => {
      const type = format === 'ttml' ? 'application/ttml+xml' : 'text/vtt';
      if (!URL.createObjectURL) return `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
      const url = URL.createObjectURL(new Blob([text], { type }));
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return url;
    },
  }),
  ytdlp: createYtdlp({ chrome, getTabState: tabState.getTabState, getSettings: settingsCache.getSettings }),
});

const router = createMessageRouter({
  whenReady, tabState, addCapture: intake.addCapture, queue, handlers: popupHandlers, hub,
});

// =============================================================================
// Listeners (all added now, in this order)
// =============================================================================

chrome.webRequest.onResponseStarted.addListener(
  intake.handleResponseStarted,
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] },
  ['responseHeaders'],
);

// These wait for `ready`: an event that wakes the worker must not be undone
// by restore() merging the previous page's stored captures back in.
chrome.tabs.onRemoved.addListener((tabId) => whenReady().then(() => {
  tabState.forgetTab(tabId, { keepEmptyCaptures: false });
}));

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0) whenReady().then(() => clearTab(d.tabId));
});

chrome.webNavigation.onHistoryStateUpdated.addListener(intake.handleHistoryStateUpdated);

chrome.downloads.onChanged.addListener((delta) => { whenReady().then(() => queue.handleDownloadChanged(delta)); });

chrome.notifications.onClicked.addListener(downloads.handleNotificationClicked);
chrome.notifications.onClosed.addListener(downloads.handleNotificationClosed);

onSettingsChanged(() => {
  settingsCache.invalidate();
  whenReady().then(() => queue.pump()).catch(() => {});
  hub.settingsChanged();
  for (const tabId of tabState.tabIds()) tabChanged(tabId);
});

chrome.runtime.onMessage.addListener(router.onMessage);
chrome.runtime.onConnect.addListener(router.onConnect);

// =============================================================================
// Start
// =============================================================================

// `ready` means the maps are restored. Rehydrating the queue runs after it,
// separately, so a queue error can't block every later event and request.
const ready = tabState.start();
ready
  .then(() => queue.rehydrate())
  .then(() => offscreenClient.checkOffscreenJobs())
  .catch((err) => console.warn('[vdl] rehydrate failed:', err))
  .finally(() => downloads.ensurePolling());
