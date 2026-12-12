import {
  classifyMedia,
  isSegmentUrl,
  isExtractorOwned,
  dedupKey,
  resolveKind,
  mergeCapture,
} from './media-utils.js';

// =============================================================================
// 1. Constants
// =============================================================================

const BADGE_COLOR = '#2563eb';
const BADGE_COLOR_AMBER = '#d97706';
const FIFO_CAP = 200;
const DEBOUNCE_MS = 100;

// =============================================================================
// 10. Offscreen document lifecycle
// =============================================================================

/**
 * HLS jobs are persisted in chrome.storage.session as `hlsjob:<requestId>` →
 * { filename, saveAs, downloadId?, blobUrl? } so a service-worker restart
 * mid-download doesn't lose where to save the result or which blob to free.
 * A job record exists from hls.start until its file is saved (or it fails).
 */
const JOB_PREFIX = 'hlsjob:';

async function getJob(requestId) {
  const key = JOB_PREFIX + requestId;
  const got = await chrome.storage.session.get(key);
  return got[key] || null;
}

function putJob(requestId, job) {
  return chrome.storage.session.set({ [JOB_PREFIX + requestId]: job });
}

function dropJob(requestId) {
  return chrome.storage.session.remove(JOB_PREFIX + requestId);
}

/** @returns {Promise<Array<[string, object]>>} [requestId, job] pairs */
async function listJobs() {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(JOB_PREFIX))
    .map(([k, v]) => [k.slice(JOB_PREFIX.length), v]);
}

/**
 * Map of requestId → chrome.runtime.Port opened by popup for progress relay.
 * @type {Map<string, chrome.runtime.Port>}
 */
const hlsPorts = new Map();

/**
 * Buffer of progress/done/error messages keyed by requestId, held until the
 * popup port connects (avoids dropping messages that arrive before the port).
 * @type {Map<string, Array<object>>}
 */
const hlsBuffers = new Map();

/**
 * Relay a message to the popup port for requestId. If the port is not yet
 * connected, buffer the message so it can be flushed on connect.
 * @param {string} requestId
 * @param {object} msg
 */
function relayToPort(requestId, msg) {
  const port = hlsPorts.get(requestId);
  if (port) {
    try { port.postMessage(msg); } catch { /* popup closed */ }
    return;
  }
  // Popup not connected: buffer, but keep only the latest progress update so
  // a long download with the popup closed doesn't pile up thousands.
  let buf = hlsBuffers.get(requestId) || [];
  if (msg.type === 'hls.progress' && !msg.phase) {
    buf = buf.filter((m) => !(m.type === 'hls.progress' && !m.phase));
  }
  buf.push(msg);
  hlsBuffers.set(requestId, buf);
}

/**
 * Clear the port and buffer entries for a requestId after a grace period to
 * avoid leaks when the popup port never connects (e.g. popup was closed).
 * @param {string} requestId
 */
function schedulePortCleanup(requestId) {
  setTimeout(() => {
    hlsPorts.delete(requestId);
    hlsBuffers.delete(requestId);
  }, 5000);
}

/** Grace period (ms) before closing idle offscreen document. */
const OFFSCREEN_GRACE_MS = 30_000;
let _offscreenCloseTimer = null;

/**
 * Serialises concurrent ensureOffscreen calls so only one createDocument
 * is ever in-flight at a time.
 * @type {Promise<void>|null}
 */
let _creatingOffscreen = null;

/**
 * Ensure the offscreen document exists. Creates it if absent.
 * Concurrent callers share the same in-flight promise to avoid a race where
 * two callers both pass the hasDocument() check and both call createDocument.
 * @returns {Promise<void>}
 */
async function ensureOffscreen() {
  if (_creatingOffscreen) return _creatingOffscreen;
  _creatingOffscreen = _doEnsureOffscreen().finally(() => { _creatingOffscreen = null; });
  return _creatingOffscreen;
}

/**
 * Internal: do the actual offscreen document creation work.
 * @returns {Promise<void>}
 */
async function _doEnsureOffscreen() {
  // chrome.offscreen.hasDocument() requires the offscreen permission.
  let exists = false;
  try {
    exists = await chrome.offscreen.hasDocument();
  } catch {
    exists = false;
  }
  if (exists) return;

  // Try with both BLOBS + WORKERS; fall back to WORKERS alone if rejected.
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['BLOBS', 'WORKERS'],
      justification: 'Run ffmpeg.wasm for HLS muxing',
    });
  } catch (firstErr) {
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Run ffmpeg.wasm for HLS muxing',
      });
    } catch (secondErr) {
      throw new Error('Could not create offscreen document: ' + secondErr.message);
    }
  }
}

/**
 * Close the offscreen document after a grace period when no job is running
 * and no finished blob is still waiting to be saved (blob URLs live there).
 */
function maybeCloseOffscreen() {
  if (_offscreenCloseTimer) clearTimeout(_offscreenCloseTimer);
  _offscreenCloseTimer = setTimeout(async () => {
    _offscreenCloseTimer = null;
    try {
      if ((await listJobs()).length > 0) return;
      const exists = await chrome.offscreen.hasDocument();
      if (exists) await chrome.offscreen.closeDocument();
    } catch {
      // Non-fatal — document may already be gone
    }
  }, OFFSCREEN_GRACE_MS);
}

/**
 * Relay hls.progress / hls.done / hls.error messages from the offscreen
 * document to the popup via the long-lived port the popup opened.
 * Messages that arrive before the port connects are buffered for later flush.
 */
chrome.runtime.onMessage.addListener((message, _sender) => {
  if (message.type === 'hls.progress') {
    relayToPort(message.requestId, message);
    // Do not call sendResponse — this is a fire-and-forget relay.
    return false;
  }
  if (message.type === 'hls.finished') {
    onJobFinished(message);
    return false;
  }
  return false;
});

/**
 * The offscreen doc finished a job (its own event, so this works even if the
 * SW was restarted while the download ran). Save the blob or report the error.
 */
async function onJobFinished(msg) {
  const { requestId } = msg;
  const fail = async (error) => {
    if (msg.blobUrl) revokeBlob(msg.blobUrl);
    await dropJob(requestId);
    relayToPort(requestId, { type: 'hls.error', requestId, error });
    schedulePortCleanup(requestId);
    maybeCloseOffscreen();
  };

  if (!msg.ok) return fail(msg.error || 'Download failed');

  const job = await getJob(requestId);
  if (!job) return fail('Cancelled'); // cancelled after the mux finished

  const dlOptions = { url: msg.blobUrl, filename: job.filename };
  if (job.saveAs != null) dlOptions.saveAs = Boolean(job.saveAs);
  chrome.downloads.download(dlOptions, async (downloadId) => {
    if (chrome.runtime.lastError) {
      await fail(chrome.runtime.lastError.message);
      return;
    }
    await putJob(requestId, { ...job, downloadId, blobUrl: msg.blobUrl });
    relayToPort(requestId, { type: 'hls.done', requestId, sizeBytes: msg.sizeBytes });
    schedulePortCleanup(requestId);
  });
}

/**
 * Accept long-lived ports from the popup.
 * Name format: 'hls-<requestId>'
 */
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('hls-')) return;
  const requestId = port.name.slice('hls-'.length);
  hlsPorts.set(requestId, port);

  // Flush any messages that arrived before the port connected
  const buf = hlsBuffers.get(requestId);
  if (buf) {
    for (const m of buf) {
      try { port.postMessage(m); } catch { /* popup closed mid-flush */ }
    }
    hlsBuffers.delete(requestId);
  }

  port.onDisconnect.addListener(() => {
    hlsPorts.delete(requestId);
  });
});

function revokeBlob(blobUrl) {
  chrome.runtime.sendMessage({ type: 'hls.revoke', blobUrl }).catch(() => {});
}

// Once the browser has finished (or given up) writing an HLS result, free the
// blob in the offscreen doc and drop the job record.
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state) return;
  const st = delta.state.current;
  if (st !== 'complete' && st !== 'interrupted') return;
  for (const [requestId, job] of await listJobs()) {
    if (job.downloadId === delta.id) {
      if (job.blobUrl) revokeBlob(job.blobUrl);
      await dropJob(requestId);
      maybeCloseOffscreen();
      return;
    }
  }
});

/** Optional capture fields content scripts may send (card metadata). */
const CARD_FIELDS = ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height',
  'bitrateKbps', 'container', 'group', 'ciphered'];

// =============================================================================
// 2. State
// =============================================================================

/** @type {Map<number, Array<object>>} tabId → MediaEntry[] */
const captureMap = new Map();

/** @type {Map<number, ReturnType<typeof setTimeout>>} tabId → pending debounce timer */
const debounceTimers = new Map();

// =============================================================================
// 3. Classification helpers
// =============================================================================

// classifyMedia, dedupKey etc. live in media-utils.js (pure, unit-tested).

// =============================================================================
// 4. Capture store ops
// =============================================================================

/** Persist a tab's captures to session storage (debounced). */
const persistDebounced = (tabId) => {
  if (debounceTimers.has(tabId)) {
    clearTimeout(debounceTimers.get(tabId));
  }
  const timer = setTimeout(() => {
    debounceTimers.delete(tabId);
    const entries = captureMap.get(tabId) || [];
    chrome.storage.session.set({ [`captures:${tabId}`]: entries });
  }, DEBOUNCE_MS);
  debounceTimers.set(tabId, timer);
};

/** Update badge to reflect current capture count for a tab.
 *  Badge is amber when the tab has captures but ALL are ciphered
 *  (i.e. detected but not downloadable), blue otherwise.
 */
const updateBadge = (tabId) => {
  const entries = captureMap.get(tabId) || [];
  const count = entries.length;
  const allCiphered = count > 0 && entries.every((e) => e.kind === 'ciphered');
  chrome.action.setBadgeText({ tabId, text: count === 0 ? '' : String(count) });
  chrome.action.setBadgeBackgroundColor({
    tabId,
    color: allCiphered ? BADGE_COLOR_AMBER : BADGE_COLOR,
  });
};

/**
 * Add a MediaEntry to the store for the given tab.
 * Handles dedup, FIFO cap, badge, and debounced persist.
 * @param {number} tabId
 * @param {object} entry
 */
const addCapture = (tabId, entry) => {
  if (!captureMap.has(tabId)) {
    captureMap.set(tabId, []);
  }
  const entries = captureMap.get(tabId);

  // Dedup by normalised URL (range/counter params stripped). If the same
  // stream comes back with a more specific kind (e.g. DOM said 'progressive',
  // network says 'hls'), upgrade the stored entry instead of dropping it.
  const key = dedupKey(entry.url);
  const existing = entries.find((e) => dedupKey(e.url) === key);
  if (existing) {
    // Re-sent capture: fill in fields that arrived later (duration, thumb…)
    // and upgrade kind if more specific.
    const merged = mergeCapture(existing, entry);
    if (JSON.stringify(merged) !== JSON.stringify(existing)) {
      entries[entries.indexOf(existing)] = merged;
      updateBadge(tabId);
      persistDebounced(tabId);
      tabChanged(tabId);
    }
    return;
  }

  entries.push(entry);

  // FIFO cap — drop oldest
  if (entries.length > FIFO_CAP) {
    entries.splice(0, entries.length - FIFO_CAP);
  }

  updateBadge(tabId);
  persistDebounced(tabId);
  tabChanged(tabId);
};

/**
 * Hook: a tab's captures or page meta changed. Wired to the popup hub in
 * the ui-port section.
 * @param {number} tabId
 */
function tabChanged(tabId) { /* replaced by ui hub wiring */ void tabId; }

// -----------------------------------------------------------------------------
// Page meta per tab: main <video>, favicon, title (for cards & smart sort)
// -----------------------------------------------------------------------------

/** @type {Map<number, {mainVideo: object|null, favicon: string|null, pageTitle: string|null}>} */
const pageMetaMap = new Map();

function getMeta(tabId) {
  if (!pageMetaMap.has(tabId)) pageMetaMap.set(tabId, { mainVideo: null, favicon: null, pageTitle: null });
  return pageMetaMap.get(tabId);
}

function setMeta(tabId, patch) {
  const m = { ...getMeta(tabId), ...patch };
  if (JSON.stringify(m) === JSON.stringify(getMeta(tabId))) return;
  pageMetaMap.set(tabId, m);
  chrome.storage.session.set({ [`meta:${tabId}`]: m });
  tabChanged(tabId);
}

/** Keep the larger main video; same src replaces (duration may be newer). */
function mergeMainVideo(prev, next) {
  if (!prev || !next) return next || prev;
  if (prev.src && prev.src === next.src) return next;
  return (next.area || 0) >= (prev.area || 0) ? next : prev;
}

/**
 * Clear all captures for a tab, update badge and storage.
 * @param {number} tabId
 */
const clearTab = (tabId) => {
  captureMap.set(tabId, []);
  pageMetaMap.delete(tabId);
  chrome.storage.session.remove(`meta:${tabId}`);
  tabChanged(tabId);
  updateBadge(tabId);
  // Write immediately (no debounce needed for a clear)
  if (debounceTimers.has(tabId)) {
    clearTimeout(debounceTimers.get(tabId));
    debounceTimers.delete(tabId);
  }
  chrome.storage.session.set({ [`captures:${tabId}`]: [] });
};

// =============================================================================
// 5. Badge updater
// =============================================================================

// =============================================================================
// 6. webRequest listener
// =============================================================================

chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    const { url, tabId, responseHeaders } = details;

    // Skip non-tab requests
    if (tabId < 0) return;

    // Skip data/blob URLs
    if (url.startsWith('data:') || url.startsWith('blob:')) return;

    // Extract headers (case-insensitive)
    let contentType = null;
    let contentLength = null;
    if (responseHeaders) {
      for (const h of responseHeaders) {
        const name = h.name.toLowerCase();
        if (name === 'content-type') contentType = h.value || null;
        if (name === 'content-length') {
          const parsed = parseInt(h.value, 10);
          if (!isNaN(parsed)) contentLength = parsed;
        }
      }
    }

    // Strip any charset/params from content-type for classification
    const ctBase = contentType ? contentType.split(';')[0].trim() : null;

    const kind = classifyMedia(url, ctBase);
    if (!kind) return;

    // Skip HLS/DASH segment chunks and extractor-owned chunk URLs (noise)
    if (isSegmentUrl(url) || isExtractorOwned(url)) return;

    /** @type {object} MediaEntry */
    const entry = {
      id: crypto.randomUUID(),
      url,
      kind,
      contentType: contentType || null,
      contentLength,
      foundAt: Date.now(),
      pageUrl: null,
      pageTitle: null,
      source: 'network',
      extractor: false,
    };

    // Label with the tab's title/URL so downloads get a meaningful filename
    // instead of "master.mp4" / "index.mp4".
    chrome.tabs.get(tabId)
      .then((tab) => {
        entry.pageUrl = tab.url || null;
        entry.pageTitle = tab.title || null;
        setMeta(tabId, { favicon: tab.favIconUrl || null, pageTitle: tab.title || null });
      })
      .catch(() => { /* tab gone or prerender — keep nulls */ })
      .finally(() => addCapture(tabId, entry));
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] },
  ['responseHeaders'],
);

// =============================================================================
// 7. Lifecycle listeners
// =============================================================================

// Remove captures when a tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  captureMap.delete(tabId);
  if (debounceTimers.has(tabId)) {
    clearTimeout(debounceTimers.get(tabId));
    debounceTimers.delete(tabId);
  }
  chrome.storage.session.remove([`captures:${tabId}`, `meta:${tabId}`]);
  pageMetaMap.delete(tabId);
});

// Clear captures on top-frame navigation (new page)
chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId === 0) {
    clearTab(details.tabId);
  }
});

// SPA navigation (pushState): network/DOM captures may still be valid, but
// site-extractor entries describe the previous video — drop just those.
// The extractor re-emits for the new page.
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return;
  const entries = captureMap.get(details.tabId);
  if (!entries || entries.length === 0) return;
  const kept = entries.filter((e) => !e.extractor);
  if (kept.length === entries.length) return;
  captureMap.set(details.tabId, kept);
  updateBadge(details.tabId);
  persistDebounced(details.tabId);
});

// =============================================================================
// 8. Message handler
// =============================================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type } = message;

  if (type === 'getCaptures') {
    const tabId = message.tabId;
    if (typeof tabId !== 'number') {
      sendResponse({ captures: [], error: 'tabId required' });
      return false;
    }
    const captures = captureMap.get(tabId) || [];
    sendResponse({ captures });
    return false; // synchronous
  }

  if (type === 'clearCaptures') {
    const tabId = message.tabId;
    if (typeof tabId !== 'number') {
      sendResponse({ ok: false, error: 'tabId required' });
      return true;
    }
    clearTab(tabId);
    sendResponse({ ok: true });
    return false;
  }

  if (type === 'pageMeta') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null || !message.mainVideo || typeof message.mainVideo !== 'object') {
      sendResponse({ ok: false });
      return false;
    }
    const mv = message.mainVideo;
    const clean = {
      src: typeof mv.src === 'string' ? mv.src : null,
      duration: typeof mv.duration === 'number' ? mv.duration : null,
      area: typeof mv.area === 'number' ? mv.area : 0,
    };
    setMeta(tabId, { mainVideo: mergeMainVideo(getMeta(tabId).mainVideo, clean) });
    sendResponse({ ok: true });
    return false;
  }

  if (type === 'addCapture') {
    const tabId = message.tabId != null ? message.tabId : sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'no tabId' });
      return false;
    }

    const partial = message.entry || {};
    if (typeof partial.url !== 'string' || !partial.url) {
      sendResponse({ ok: false, error: 'url required' });
      return true;
    }
    /** @type {object} MediaEntry */
    const entry = {
      id: partial.id || crypto.randomUUID(),
      url: partial.url || '',
      kind: resolveKind(partial),
      contentType: partial.contentType != null ? partial.contentType : null,
      contentLength: partial.contentLength != null ? partial.contentLength : null,
      foundAt: partial.foundAt || Date.now(),
      pageUrl: partial.pageUrl != null ? partial.pageUrl : null,
      pageTitle: partial.pageTitle != null ? partial.pageTitle : null,
      source: partial.source || 'dom',
      extractor: partial.extractor != null ? partial.extractor : false,
      note: partial.note != null ? partial.note : undefined,
    };
    // Card metadata from content scripts (see background/sources.js)
    for (const k of CARD_FIELDS) {
      if (partial[k] != null) entry[k] = partial[k];
    }
    if (sender.tab && sender.tab.favIconUrl) {
      setMeta(tabId, { favicon: sender.tab.favIconUrl, pageTitle: sender.tab.title || null });
    }

    addCapture(tabId, entry);
    sendResponse({ ok: true, id: entry.id });
    return false;
  }

  // Forward hls.probe to offscreen document and relay reply
  if (type === 'hls.probe') {
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ type: 'hls.probe', url: message.url }))
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  // Start an HLS download via offscreen
  if (type === 'hls.start') {
    (async () => {
      try {
        const { variantUrl, audioUrl, concurrency, filename, saveAs } = message;
        const entry = message.entry || {};
        const mediaUrl = variantUrl || entry.url;
        if (typeof mediaUrl !== 'string' || !mediaUrl) throw new Error('no playlist URL');

        await ensureOffscreen();
        const requestId = crypto.randomUUID();
        await putJob(requestId, { filename, saveAs: saveAs != null ? Boolean(saveAs) : null });

        // Offscreen replies at once; the result comes later as hls.finished.
        const reply = await chrome.runtime.sendMessage({
          type: 'hls.download',
          requestId,
          mediaPlaylistUrl: mediaUrl,
          audioPlaylistUrl: typeof audioUrl === 'string' ? audioUrl : null,
          concurrency: concurrency || 4,
        });
        if (!reply || !reply.ok) {
          await dropJob(requestId);
          throw new Error((reply && reply.error) || 'offscreen did not start the job');
        }
        sendResponse({ ok: true, requestId });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message || err) });
      }
    })();
    return true;  // async response
  }

  // Cancel an active HLS download
  if (type === 'hls.cancel') {
    const { requestId } = message;
    chrome.runtime.sendMessage({ type: 'hls.cancel', requestId }).catch(() => {});
    // Dropping the record also covers a cancel that lands after the mux
    // finished but before the file was saved (onJobFinished finds no job).
    dropJob(requestId).finally(maybeCloseOffscreen);
    sendResponse({ ok: true });
    return false;
  }

  // Unknown message type — don't keep channel open
  return false;
});

// =============================================================================
// 9. Init / restore
// =============================================================================

/**
 * On service-worker startup, restore in-memory state from session storage
 * so badge counts survive SW idle/wake cycles within the same browser session.
 */
const restoreFromSession = async () => {
  let all;
  try {
    all = await chrome.storage.session.get(null);
  } catch {
    return;
  }

  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith('meta:')) {
      const metaTab = parseInt(key.slice('meta:'.length), 10);
      if (!isNaN(metaTab) && value && !pageMetaMap.has(metaTab)) pageMetaMap.set(metaTab, value);
      continue;
    }
    if (!key.startsWith('captures:')) continue;
    const tabId = parseInt(key.slice('captures:'.length), 10);
    if (isNaN(tabId)) continue;
    if (!Array.isArray(value) || value.length === 0) continue;

    // Merge rather than overwrite: captures that arrived during the async
    // storage read (right after SW wake-up) must not be lost.
    const live = captureMap.get(tabId) || [];
    const liveKeys = new Set(live.map((e) => dedupKey(e.url)));
    const merged = value.filter((e) => !liveKeys.has(dedupKey(e.url))).concat(live);
    captureMap.set(tabId, merged.slice(-FIFO_CAP));

    // Restore badge (best-effort — tab may be gone)
    try {
      updateBadge(tabId);
    } catch {
      // Tab no longer exists; silently ignore
    }
  }
};

// NOTE: restoreFromSession is async; on the first event after SW wake-up
// (~1ms window) handlers may see an empty in-memory map before storage
// has been read back. Acceptable trade-off — popup re-queries on open.
// Run on every SW boot (both fresh install and wake from idle)
restoreFromSession();

// Also run on install/update so the SW is initialised after extension reload
chrome.runtime.onInstalled.addListener(() => {
  restoreFromSession();
});
