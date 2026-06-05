// =============================================================================
// 1. Constants
// =============================================================================

const BADGE_COLOR = '#2563eb';
const FIFO_CAP = 200;
const DEBOUNCE_MS = 100;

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

const PROGRESSIVE_CT = /^(video\/mp4|video\/webm|video\/quicktime|video\/x-matroska)/i;
const HLS_CT = /^(application\/vnd\.apple\.mpegurl|application\/x-mpegurl)/i;
const DASH_CT = /^application\/dash\+xml/i;

const PROGRESSIVE_EXT = /\.(mp4|webm|mov|mkv|m4v)(\?|#|$)/i;
const HLS_EXT = /\.m3u8(\?|#|$)/i;
const DASH_EXT = /\.mpd(\?|#|$)/i;
const SEGMENT_EXT = /\.(ts|m4s|aac|cmfa|cmfv)$/i;

/**
 * Classify a URL + content-type into a media kind.
 * Returns 'progressive' | 'hls' | 'dash' | null.
 * @param {string} url
 * @param {string|null} contentType
 * @returns {'progressive'|'hls'|'dash'|null}
 */
const classifyMedia = (url, contentType) => {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url;
  }

  const ct = contentType || '';

  if (PROGRESSIVE_CT.test(ct) || PROGRESSIVE_EXT.test(pathname)) return 'progressive';
  if (HLS_CT.test(ct) || HLS_EXT.test(pathname)) return 'hls';
  if (DASH_CT.test(ct) || DASH_EXT.test(pathname)) return 'dash';

  return null;
};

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

/** Update badge to reflect current capture count for a tab. */
const updateBadge = (tabId) => {
  const count = (captureMap.get(tabId) || []).length;
  chrome.action.setBadgeText({ tabId, text: count === 0 ? '' : String(count) });
  chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR });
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

  // Dedup by URL
  if (entries.some((e) => e.url === entry.url)) return;

  entries.push(entry);

  // FIFO cap — drop oldest
  if (entries.length > FIFO_CAP) {
    entries.splice(0, entries.length - FIFO_CAP);
  }

  updateBadge(tabId);
  persistDebounced(tabId);
};

/**
 * Clear all captures for a tab, update badge and storage.
 * @param {number} tabId
 */
const clearTab = (tabId) => {
  captureMap.set(tabId, []);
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

    // Skip HLS/DASH segment chunks to avoid noise
    let pathname;
    try {
      pathname = new URL(url).pathname;
    } catch {
      pathname = url;
    }
    if (SEGMENT_EXT.test(pathname)) return;

    /** @type {object} MediaEntry */
    const entry = {
      id: crypto.randomUUID(),
      url,
      kind,
      contentType: contentType || null,
      contentLength,
      foundAt: Date.now(),
      pageUrl: null,   // network layer doesn't expose initiator page reliably
      pageTitle: null,
      source: 'network',
      extractor: false,
    };

    addCapture(tabId, entry);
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
  chrome.storage.session.remove(`captures:${tabId}`);
});

// Clear captures on top-frame navigation (new page)
chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId === 0) {
    clearTab(details.tabId);
  }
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
      kind: partial.kind || 'progressive',
      contentType: partial.contentType != null ? partial.contentType : null,
      contentLength: partial.contentLength != null ? partial.contentLength : null,
      foundAt: partial.foundAt || Date.now(),
      pageUrl: partial.pageUrl != null ? partial.pageUrl : null,
      pageTitle: partial.pageTitle != null ? partial.pageTitle : null,
      source: partial.source || 'dom',
      extractor: partial.extractor != null ? partial.extractor : false,
    };

    addCapture(tabId, entry);
    sendResponse({ ok: true, id: entry.id });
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
    if (!key.startsWith('captures:')) continue;
    const tabId = parseInt(key.slice('captures:'.length), 10);
    if (isNaN(tabId)) continue;
    if (!Array.isArray(value) || value.length === 0) continue;

    captureMap.set(tabId, value);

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
