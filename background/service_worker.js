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

import { ignoredCapture } from './media-utils.js';
import { contentScriptFiles } from './content-scripts.js';
import { createHub } from './ui-hub.js';
import { saveSettings, normalizeSettings, onSettingsChanged } from './settings.js';
import { createSettingsCache } from './settings-cache.js';
import { createBadge } from './badge.js';
import { createOffscreenClient } from './offscreen-client.js';
import { createPreviewFrames } from './preview-frames.js';
import { createTabState } from './tab-state.js';
import { createCaptureIntake, captureFromMessage } from './capture-intake.js';
import { createDownloadController, jobHosts } from './download-controller.js';
import { createRefererRules } from './referer.js';

// =============================================================================
// State (restored from storage.session on start)
// =============================================================================

const settingsCache = createSettingsCache();
const { getSettings } = settingsCache;

const session = chrome.storage.session;

const tabState = createTabState({ session, getSettings, onChange: tabChanged });
const { getTabState, getMeta, setMeta, persistCaptures, findCapture, forgetTab } = tabState;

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

/** Keep the larger main video; same src replaces (duration may be newer). */
function mergeMainVideo(prev, next) {
  if (!prev || !next) return next || prev;
  if (prev.src && prev.src === next.src) return next;
  return (next.area || 0) >= (prev.area || 0) ? next : prev;
}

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

async function forceDetect(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []) || [];
  await Promise.all(frames.map(async (f) => {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'vdl.rescan' }, { frameId: f.frameId });
    } catch {
      // No content script in this frame (opened before the extension
      // loaded, or a frame we couldn't reach): inject it, which scans.
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [f.frameId] }, files: contentScriptFiles(chrome.runtime.getManifest()),
      }).catch(() => {});
    }
  }));
  for (const c of tabState.captures(tabId) || []) {
    const info = tabState.getProbe(c.url);
    if (c.kind === 'hls' && (!info || !info.ok)) probe(c.url, tabId, true);
    else if (c.kind === 'dash' && !c.extractor && (!info || !info.ok)) probe(c.url, tabId, true, 'dash', c.pageUrl);
  }
  tabChanged(tabId);
}

/** request type → async handler returning the reply payload */
const HANDLERS = {
  async download(m) { return startDownload(m); },
  async cancel(m) { await queue.cancel(m.jobId); return {}; },
  async stop(m) { await queue.stop(m.jobId); return {}; },
  async rename(m) {
    tabState.rename(m.tabId, m.sourceId, m.name);
    tabChanged(m.tabId);
    return {};
  },
  async hideSource(m) {
    tabState.hideSource(m.tabId, m.sourceId);
    tabChanged(m.tabId);
    return {};
  },
  async thumbBroken(m) {
    const { sources } = await getTabState(m.tabId);
    const s = sources.find((x) => x.id === m.sourceId);
    if (s) requestFrames(m.tabId, [s], true);
    return {};
  },
  async revealHidden(m) {
    tabState.revealHidden(m.tabId);
    tabChanged(m.tabId);
    return {};
  },
  async forceDetect(m) { await forceDetect(m.tabId); return {}; },
  async clearList(m) { clearTab(m.tabId); return {}; },
  async openFolder() { chrome.downloads.showDefaultFolder(); return {}; },
  async showFile(m) {
    const [item] = await chrome.downloads.search({ id: m.downloadId });
    if (!item || item.exists === false) throw new Error('The file was moved or deleted.');
    chrome.downloads.show(m.downloadId);
    return {};
  },
  async retry(m) { return { job: await queue.retry(m.historyId) }; },
  async getHistory() { return { history: await queue.getHistory() }; },
  async clearHistory() { await queue.clearHistory(); return {}; },
  async getSettings() { return { settings: await getSettings() }; },
  async saveSettings(m) {
    const s = normalizeSettings(m.settings || {});
    await saveSettings(s);
    settingsCache.set(s);
    return { settings: s };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type } = message || {};

  // --- from content scripts ---
  if (type === 'addCapture') {
    // A content script always speaks for its own tab; only the extension's own pages may name one.
    const ownPage = (sender.url || '').startsWith(chrome.runtime.getURL(''));
    const tabId = ownPage && message.tabId != null ? message.tabId : sender.tab?.id;
    const partial = message.entry || {};
    if (tabId == null || typeof partial.url !== 'string' || !partial.url) {
      sendResponse({ ok: false, error: 'tabId and url required' });
      return false;
    }
    const entry = captureFromMessage(partial);
    if (ignoredCapture(entry)) {
      sendResponse({ ok: true, ignored: true });
      return false;
    }
    ready.then(() => {
      if (sender.tab && sender.tab.favIconUrl) {
        setMeta(tabId, { favicon: sender.tab.favIconUrl, pageTitle: sender.tab.title || null });
      }
      addCapture(tabId, entry);
    });
    sendResponse({ ok: true, id: entry.id });
    return false;
  }
  if (type === 'pageMeta') {
    const tabId = sender.tab && sender.tab.id;
    const mv = message.mainVideo;
    if (tabId == null || !mv || typeof mv !== 'object') { sendResponse({ ok: false }); return false; }
    const clean = {
      src: typeof mv.src === 'string' ? mv.src : null,
      duration: typeof mv.duration === 'number' ? mv.duration : null,
      area: typeof mv.area === 'number' ? mv.area : 0,
    };
    ready.then(() => setMeta(tabId, { mainVideo: mergeMainVideo(getMeta(tabId).mainVideo, clean) }));
    sendResponse({ ok: true });
    return false;
  }

  // --- from the offscreen document (and nothing else) ---
  const fromOffscreen = !sender.tab && sender.url === chrome.runtime.getURL('offscreen/offscreen.html');
  if (['hls.progress', 'hls.finished', 'rec.progress', 'rec.part'].includes(type) && !fromOffscreen) return false;
  if (type === 'rec.progress') { ready.then(() => queue.handleRecProgress(message)); return false; }
  if (type === 'rec.part') { ready.then(() => queue.handleRecPart(message)); return false; }
  if (type === 'hls.progress') { ready.then(() => queue.handleHlsProgress(message)); return false; }
  if (type === 'hls.finished') { ready.then(() => queue.handleHlsFinished(message)); return false; }

  // --- from the popup ---
  // Only the extension's own popup pages may drive downloads and settings.
  const handler = HANDLERS[type];
  if (!handler || !(sender.url || '').startsWith(chrome.runtime.getURL('popup/'))) return false;
  ready
    .then(() => handler(message))
    .then((res) => sendResponse({ ok: true, ...res }))
    .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ui') return;
  if (!((port.sender && port.sender.url) || '').startsWith(chrome.runtime.getURL('popup/'))) {
    port.disconnect();
    return;
  }
  port.onMessage.addListener((m) => {
    if (m && m.type === 'subscribe' && typeof m.tabId === 'number') hub.subscribe(port, m.tabId);
  });
});

// `ready` means the maps are restored. Rehydrating the queue runs after it,
// separately, so a queue error can't block every later event and request.
const ready = tabState.start();
ready
  .then(() => queue.rehydrate())
  .then(() => checkHls())
  .catch((err) => console.warn('[vdl] rehydrate failed:', err))
  .finally(() => ensurePolling());
