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

import {
  classifyMedia,
  isSegmentUrl,
  isExtractorOwned,
  ignoredCapture,
  reachesPrivate,
  tabDashPieces,
  isDashPieceCapture,
  dedupKey,
  resolveKind,
  mergeCapture,
} from './media-utils.js';
import { effectiveFilename } from './sources.js';
import { contentScriptFiles } from './content-scripts.js';
import { probeHls } from './hls-probe.js';
import { probeDash } from './dash-probe.js';
import { createQueue, usesOffscreen } from './downloads.js';
import { createHub } from './ui-hub.js';
import { saveSettings, normalizeSettings, onSettingsChanged } from './settings.js';
import { createSettingsCache } from './settings-cache.js';
import { createBadge } from './badge.js';
import { createOffscreenClient, createOffscreenAdapter } from './offscreen-client.js';
import { createPreviewFrames } from './preview-frames.js';
import { createTabState, FIFO_CAP } from './tab-state.js';
import { joinDownloadPath } from './filename-core.js';
import { createRefererRules } from './referer.js';
import { checkFile } from './file-check.js';

const POLL_MS = 1000;
/** Every this many polls, ask the offscreen document which HLS jobs it still runs. */
const HLS_CHECK_TICKS = 5;

/** Optional capture fields content scripts may send (card metadata). */
const CARD_FIELDS = ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height',
  'bitrateKbps', 'container', 'group', 'ciphered', 'hint'];

// =============================================================================
// State (restored from storage.session on start)
// =============================================================================

const probing = new Set();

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

/** Hosts a job fetches from (its file, playlists or manifest). */
function jobHosts(job) {
  const o = job.option || {};
  return [o.url, o.hlsVariantUrl, o.hlsAudioUrl, o.dashUrl].filter(Boolean).map((u) => {
    try { return new URL(u).hostname; } catch { return null; }
  });
}

function addCapture(tabId, entry) {
  if (reachesPrivate(entry)) return; // never request the local network for a public page
  const entries = tabState.ensureCaptures(tabId);
  // A piece of a DASH stream on this page (e.g. seg_12.m4v): the DASH card covers it.
  if (isDashPieceCapture(entry, tabDashPieces(entries, (u) => tabState.getProbe(u)))) return;

  // Dedup by normalised URL; a re-sent capture fills in late fields
  // (duration, thumbnail…) and may upgrade its kind.
  const key = dedupKey(entry.url);
  const idx = entries.findIndex((e) => dedupKey(e.url) === key);
  if (idx >= 0) {
    const merged = mergeCapture(entries[idx], entry);
    if (JSON.stringify(merged) === JSON.stringify(entries[idx])) return;
    entries[idx] = merged;
  } else {
    entries.push(entry);
    if (entries.length > FIFO_CAP) entries.splice(0, entries.length - FIFO_CAP);
  }
  persistCaptures(tabId);
  tabChanged(tabId);
  const stored = idx >= 0 ? entries[idx] : entry;
  // The Referer rule must be in place before the probe's first request.
  const refererReady = referers.ensure(entry.url, stored.pageUrl);
  if (stored.kind === 'hls') refererReady.then(() => probe(entry.url, tabId));
  else if (stored.kind === 'dash' && !stored.extractor) {
    dropDashPieces(tabId); // pieces seen before this manifest, if it was probed already
    refererReady.then(() => probe(entry.url, tabId, false, 'dash', stored.pageUrl));
  }
  else if (stored.kind === 'progressive' && !stored.extractor && !stored.contentType && !stored.notMedia) {
    refererReady.then(() => checkFileCapture(tabId, stored.url));
  }
}

/** Remove captures that turned out to be pieces of a probed DASH stream on the tab. */
function dropDashPieces(tabId) {
  const entries = tabState.captures(tabId);
  if (!entries) return;
  const list = tabDashPieces(entries, (u) => tabState.getProbe(u));
  if (!list.length) return;
  let changed = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isDashPieceCapture(entries[i], list)) { entries.splice(i, 1); changed = true; }
  }
  if (changed) {
    persistCaptures(tabId);
    tabChanged(tabId);
  }
}

const fileChecks = new Set();

/**
 * A file link found in the page has no Content-Type yet: ask the server for
 * one byte to learn its type (web pages / JSON get no card) and its size.
 */
async function checkFileCapture(tabId, url) {
  const key = dedupKey(url);
  if (fileChecks.has(key)) return;
  fileChecks.add(key);
  try {
    const info = await checkFile(url);
    if (!info) return; // refused / offline: unknown, keep the card
    const e = findCapture(tabId, key);
    if (!e) return;
    if (!e.contentType) e.contentType = info.contentType;
    if (e.contentLength == null && info.contentLength) e.contentLength = info.contentLength;
    if (info.notMedia) e.notMedia = true;
    persistCaptures(tabId);
    tabChanged(tabId);
  } finally {
    fileChecks.delete(key);
  }
}

/**
 * Fetch + parse an HLS playlist or DASH manifest once; cards fill in when it
 * lands. DASH pieces may come from other hosts than the .mpd: give them the
 * page's Referer too.
 */
async function probe(url, tabId, force = false, kind = 'hls', pageUrl = null) {
  if (probing.has(url) || (!force && tabState.hasProbe(url))) return;
  probing.add(url);
  try {
    const info = kind === 'dash' ? await probeDash(url) : await probeHls(url);
    if (kind === 'dash' && info.ok) {
      await Promise.all(info.hosts.map((h) => referers.ensure('https://' + h + '/', pageUrl)));
    }
    tabState.saveProbe(url, info);
    if (kind === 'dash' && info.ok) dropDashPieces(tabId);
  } finally {
    probing.delete(url);
  }
  tabChanged(tabId);
}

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
  (details) => {
    const { url, tabId, responseHeaders } = details;
    if (tabId < 0 || url.startsWith('data:') || url.startsWith('blob:')) return;

    let contentType = null;
    let contentLength = null;
    for (const h of responseHeaders || []) {
      const name = h.name.toLowerCase();
      if (name === 'content-type') contentType = h.value || null;
      if (name === 'content-length') {
        const n = parseInt(h.value, 10);
        if (!isNaN(n)) contentLength = n;
      }
    }
    const kind = classifyMedia(url, contentType ? contentType.split(';')[0].trim() : null);
    if (!kind || isSegmentUrl(url) || isExtractorOwned(url)) return;

    const entry = {
      id: crypto.randomUUID(), url, kind,
      contentType, contentLength,
      foundAt: Date.now(), pageUrl: null, pageTitle: null,
      source: 'network', extractor: false,
    };
    // Label with the tab's title/URL so cards and filenames are meaningful.
    chrome.tabs.get(tabId)
      .then((tab) => {
        entry.pageUrl = tab.url || null;
        entry.pageTitle = tab.title || null;
        setMeta(tabId, { favicon: tab.favIconUrl || null, pageTitle: tab.title || null });
      })
      .catch(() => { /* tab gone or prerender */ })
      .finally(() => ready.then(() => addCapture(tabId, entry)));
  },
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

// SPA navigation: extractor entries describe the previous video; drop them.
// The extractor re-emits for the new page.
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => ready.then(() => {
  if (d.frameId !== 0) return;
  const entries = tabState.captures(d.tabId);
  if (!entries) return;
  const kept = entries.filter((e) => !e.extractor);
  if (kept.length === entries.length) return;
  tabState.setCaptures(d.tabId, kept);
  persistCaptures(d.tabId);
  tabChanged(d.tabId);
}));

function captureFromMessage(partial) {
  const entry = {
    id: partial.id || crypto.randomUUID(),
    url: partial.url,
    kind: resolveKind(partial),
    contentType: partial.contentType ?? null,
    contentLength: partial.contentLength ?? null,
    foundAt: partial.foundAt || Date.now(),
    pageUrl: partial.pageUrl ?? null,
    pageTitle: partial.pageTitle ?? null,
    source: partial.source || 'dom',
    extractor: Boolean(partial.extractor),
  };
  if (partial.note != null) entry.note = partial.note;
  for (const k of CARD_FIELDS) if (partial[k] != null) entry[k] = partial[k];
  return entry;
}

// =============================================================================
// Offscreen document (HLS fetch + ffmpeg mux)
// =============================================================================

// Read lazily: the queue is built below with this client's adapter.
const { ensureOffscreen, maybeCloseOffscreen, checkHls } = createOffscreenClient({ getQueue: () => queue });

// =============================================================================
// Download queue
// =============================================================================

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
    hub.jobChanged(job);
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
    if (++tick % HLS_CHECK_TICKS === 0 && jobs.some(usesOffscreen)) checkHls().catch(() => {});
  }, POLL_MS);
}

chrome.downloads.onChanged.addListener((delta) => { ready.then(() => queue.handleDownloadChanged(delta)); });

chrome.notifications.onClicked.addListener(async (jobId) => {
  const key = `notif:${jobId}`;
  let downloadId = (await session.get(key))[key];
  if (downloadId == null) {
    const entry = (await queue.getHistory()).find((h) => h.id === jobId);
    downloadId = entry ? entry.downloadId : null;
  }
  if (downloadId != null) chrome.downloads.show(downloadId);
  chrome.notifications.clear(jobId);
  session.remove(key);
});
chrome.notifications.onClosed.addListener((jobId) => { session.remove(`notif:${jobId}`); });

onSettingsChanged(() => {
  settingsCache.invalidate();
  ready.then(() => queue.pump()).catch(() => {});
  hub.settingsChanged();
  for (const tabId of tabState.tabIds()) tabChanged(tabId);
});

// =============================================================================
// Popup requests
// =============================================================================

/** The MP3 option at the user's audio quality (else the first MP3). */
function pickMp3Option(source, audioQuality) {
  const mp3 = source.options.filter((o) => o.mp3Kbps);
  return mp3.find((o) => String(o.mp3Kbps) === String(audioQuality)) || mp3[0] || null;
}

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
