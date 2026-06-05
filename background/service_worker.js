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

/** Set of active HLS download requestIds. */
const hlsActiveIds = new Set();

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
  const buf = hlsBuffers.get(requestId) || [];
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
 * Close the offscreen document after a grace period when no downloads remain.
 */
function maybeCloseOffscreen() {
  if (hlsActiveIds.size > 0) return;
  if (_offscreenCloseTimer) clearTimeout(_offscreenCloseTimer);
  _offscreenCloseTimer = setTimeout(async () => {
    _offscreenCloseTimer = null;
    if (hlsActiveIds.size > 0) return; // re-check
    try {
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
  if (
    message.type === 'hls.progress' ||
    message.type === 'hls.done' ||
    message.type === 'hls.error'
  ) {
    relayToPort(message.requestId, message);
    // Do not call sendResponse — this is a fire-and-forget relay.
    return false;
  }
  return false;
});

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
      note: partial.note != null ? partial.note : undefined,
    };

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
        await ensureOffscreen();
        const { variantUrl, concurrency, filename, saveAs } = message;
        const entry = message.entry;
        const requestId = crypto.randomUUID();
        const mediaUrl = variantUrl || entry.url;

        hlsActiveIds.add(requestId);

        // Kick off the download in the background — do not await here so that
        // sendResponse is called immediately with the requestId.
        chrome.runtime.sendMessage({
          type: 'hls.download',
          requestId,
          mediaPlaylistUrl: mediaUrl,
          concurrency: concurrency || 4,
        })
          .then((result) => {
            hlsActiveIds.delete(requestId);
            maybeCloseOffscreen();
            if (!result || !result.ok) {
              const errMsg = (result && result.error) || 'Download failed';
              relayToPort(requestId, { type: 'hls.error', requestId, error: errMsg });
              schedulePortCleanup(requestId);
              return;
            }
            // Trigger browser download from the blob URL
            const dlOptions = { url: result.blobUrl, filename };
            if (saveAs != null) dlOptions.saveAs = Boolean(saveAs);
            chrome.downloads.download(dlOptions, () => {
              if (chrome.runtime.lastError) {
                relayToPort(requestId, { type: 'hls.error', requestId, error: chrome.runtime.lastError.message });
              } else {
                relayToPort(requestId, { type: 'hls.done', requestId, sizeBytes: result.sizeBytes });
              }
              schedulePortCleanup(requestId);
            });
          })
          .catch((err) => {
            hlsActiveIds.delete(requestId);
            maybeCloseOffscreen();
            relayToPort(requestId, { type: 'hls.error', requestId, error: String(err) });
            schedulePortCleanup(requestId);
          });

        sendResponse({ ok: true, requestId });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;  // async response
  }

  // Cancel an active HLS download
  if (type === 'hls.cancel') {
    const { requestId } = message;
    chrome.runtime.sendMessage({ type: 'hls.cancel', requestId }).catch(() => {});
    hlsActiveIds.delete(requestId);
    maybeCloseOffscreen();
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
