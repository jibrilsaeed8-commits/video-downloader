/**
 * service_worker.js — capture intake, per-tab card state, the download queue
 * and the popup connection.
 *
 *   captures (webRequest + content scripts)
 *     → per-tab captureMap (+ page meta, renames, hidden, HLS probe cache)
 *     → buildSources()  → cards        → ui-hub → popup
 *   popup requests → download queue (downloads.js) → chrome.downloads / offscreen
 *
 * Everything that must survive the SW being stopped lives in
 * chrome.storage.session; `ready` restores it before any handler reads state.
 */

import { createHub } from './ui-hub.js';
import { onSettingsChanged } from './settings.js';
import { createSettingsCache } from './settings-cache.js';
import { createBadge } from './badge.js';
import { createOffscreenClient } from './offscreen-client.js';
import { createPreviewFrames } from './preview-frames.js';
import { createTabState } from './tab-state.js';
import { createCaptureIntake } from './capture-intake.js';
import { createDownloadController, jobHosts } from './download-controller.js';
import { createPopupHandlers } from './popup-api.js';
import { createMessageRouter } from './messages.js';
import { createRefererRules } from './referer.js';

// =============================================================================
// State (restored from storage.session on start)
// =============================================================================

const settingsCache = createSettingsCache();
const { getSettings } = settingsCache;

const session = chrome.storage.session;

const tabState = createTabState({ session, getSettings, onChange: tabChanged });
const { getTabState, persistCaptures, findCapture, forgetTab } = tabState;

// Only tabs with an open popup get frames grabbed for their cards.
const hub = createHub({
  getTabState: async (tabId) => {
    const state = await getTabState(tabId);
    requestFrames(tabId, state.sources);
    return state;
  },
  listJobs: () => queue.listActive(),
});

const badge = createBadge({ getTabState });
/** Something about a tab's cards changed: refresh open popups and the badge. */
function tabChanged(tabId) {
  hub.tabChanged(tabId);
  badge.refresh(tabId);
}

// =============================================================================
// Capture store
// =============================================================================

// Preview frames for cards with no site thumbnail (grabbed in the offscreen doc).
const { requestFrames, forgetTried: forgetTriedFrames } = createPreviewFrames({
  ensureOffscreen: () => ensureOffscreen(),
  maybeCloseOffscreen: () => maybeCloseOffscreen(),
  findCapture,
  persist: persistCaptures,
  onChange: tabChanged,
});

// CDNs that refuse requests without the site's Referer (HTTP 412/403) get
// it on the extension's own requests; see referer.js.
// A host a running download uses keeps its rule until the download ends.
const referers = createRefererRules(chrome.declarativeNetRequest, {
  isBusy: async (host) => (await queue.listActive()).some((job) => jobHosts(job).includes(host)),
});

const intake = createCaptureIntake({ tabState, referers, onChange: tabChanged });
const { addCapture, probe } = intake;

function clearTab(tabId) {
  forgetTab(tabId, { keepEmptyCaptures: true });
  forgetTriedFrames(); // reloaded pages get their frames again
  tabChanged(tabId);
}

// =============================================================================
// Capture sources: network sniffer + content scripts
// =============================================================================

chrome.webRequest.onResponseStarted.addListener(
  intake.handleResponseStarted,
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] },
  ['responseHeaders'],
);

// These wait for `ready`: an event that wakes the worker must not be undone
// by restore() merging the previous page's stored captures back in.
chrome.tabs.onRemoved.addListener((tabId) => ready.then(() => {
  forgetTab(tabId, { keepEmptyCaptures: false });
}));

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0) ready.then(() => clearTab(d.tabId));
});

chrome.webNavigation.onHistoryStateUpdated.addListener(intake.handleHistoryStateUpdated);

// =============================================================================
// Offscreen document (HLS fetch + ffmpeg mux)
// =============================================================================

// Read lazily: the queue is built below with this client's adapter.
const offscreenClient = createOffscreenClient({ getQueue: () => queue });
const { ensureOffscreen, maybeCloseOffscreen, checkHls } = offscreenClient;

// =============================================================================
// Download queue
// =============================================================================

const downloads = createDownloadController({
  session, getSettings, getTabState, offscreenClient, onJobChanged: (job) => hub.jobChanged(job),
});
const { queue, ensurePolling, startDownload } = downloads;

chrome.downloads.onChanged.addListener((delta) => { ready.then(() => queue.handleDownloadChanged(delta)); });

chrome.notifications.onClicked.addListener(downloads.handleNotificationClicked);
chrome.notifications.onClosed.addListener(downloads.handleNotificationClosed);

onSettingsChanged(() => {
  settingsCache.invalidate();
  ready.then(() => queue.pump()).catch(() => {});
  hub.settingsChanged();
  for (const tabId of tabState.tabIds()) tabChanged(tabId);
});

// =============================================================================
// Popup requests
// =============================================================================

const HANDLERS = createPopupHandlers({
  tabState, queue, probe, requestFrames, startDownload, clearTab, onChange: tabChanged, settingsCache,
});

const router = createMessageRouter({
  whenReady: tabState.whenReady, tabState, addCapture, queue, handlers: HANDLERS, hub,
});
chrome.runtime.onMessage.addListener(router.onMessage);
chrome.runtime.onConnect.addListener(router.onConnect);

// `ready` means the maps are restored. Rehydrating the queue runs after it,
// separately, so a queue error can't block every later event and request.
const ready = tabState.start();
ready
  .then(() => queue.rehydrate())
  .then(() => checkHls())
  .catch((err) => console.warn('[vdl] rehydrate failed:', err))
  .finally(() => ensurePolling());
