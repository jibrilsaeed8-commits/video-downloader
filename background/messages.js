/**
 * messages.js — the service worker's runtime messages and the popup's 'ui'
 * port. Each message is checked against who may send it, then handed on:
 * content scripts report captures and page meta, the offscreen page reports
 * job progress, the popup makes requests (handlers in popup-api.js) and
 * subscribes to live updates.
 *
 * Content-script and offscreen messages are answered at once (`return
 * false`); popup requests are answered once handled (`return true`).
 */

import { ignoredCapture } from './media-utils.js';
import { captureFromMessage } from './capture-intake.js';

/** Keep the larger main video; same src replaces (duration may be newer). */
function mergeMainVideo(prev, next) {
  if (!prev || !next) return next || prev;
  if (prev.src && prev.src === next.src) return next;
  return (next.area || 0) >= (prev.area || 0) ? next : prev;
}

/** The fields of a pageMeta message's main video that are kept, typed. */
function cleanMainVideo(mv) {
  return {
    src: typeof mv.src === 'string' ? mv.src : null,
    duration: typeof mv.duration === 'number' ? mv.duration : null,
    area: typeof mv.area === 'number' ? mv.area : 0,
  };
}

/**
 * @param {object} o
 * @param {() => Promise<void>} o.whenReady  tab state restored
 * @param {ReturnType<import('./tab-state.js').createTabState>} o.tabState
 * @param {(tabId: number, entry: object) => void} o.addCapture
 * @param {object} o.queue  the download queue
 * @param {Record<string, (m: object) => Promise<object>>} o.handlers  popup request handlers
 * @param {{subscribe: (port: object, tabId: number) => void}} o.hub
 */
export function createMessageRouter({ whenReady, tabState, addCapture, queue, handlers, hub }) {
  const { getMeta, setMeta } = tabState;

  /** Offscreen page events → the queue's handler for each. */
  const offscreenEvents = new Map([
    ['rec.progress', (m) => queue.handleRecProgress(m)],
    ['rec.part', (m) => queue.handleRecPart(m)],
    ['hls.progress', (m) => queue.handleHlsProgress(m)],
    ['hls.finished', (m) => queue.handleHlsFinished(m)],
  ]);

  // --- from content scripts ---

  function addCaptureMessage(message, sender, sendResponse) {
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
    whenReady().then(() => {
      if (sender.tab && sender.tab.favIconUrl) {
        setMeta(tabId, { favicon: sender.tab.favIconUrl, pageTitle: sender.tab.title || null });
      }
      addCapture(tabId, entry);
    });
    sendResponse({ ok: true, id: entry.id });
    return false;
  }

  function pageMetaMessage(message, sender, sendResponse) {
    const tabId = sender.tab && sender.tab.id;
    const mv = message.mainVideo;
    if (tabId == null || !mv || typeof mv !== 'object') { sendResponse({ ok: false }); return false; }
    const clean = cleanMainVideo(mv);
    whenReady().then(() => setMeta(tabId, { mainVideo: mergeMainVideo(getMeta(tabId).mainVideo, clean) }));
    sendResponse({ ok: true });
    return false;
  }

  // --- from the offscreen document (and nothing else) ---

  function offscreenEvent(handle, message, sender) {
    const fromOffscreen = !sender.tab && sender.url === chrome.runtime.getURL('offscreen/offscreen.html');
    if (!fromOffscreen) return false;
    whenReady().then(() => handle(message));
    return false;
  }

  // --- from the popup ---

  function popupRequest(type, message, sender, sendResponse) {
    // Only the extension's own popup pages may drive downloads and settings.
    const handler = handlers[type];
    if (!handler || !(sender.url || '').startsWith(chrome.runtime.getURL('popup/'))) return false;
    whenReady()
      .then(() => handler(message))
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
    return true;
  }

  /** runtime.onMessage */
  function onMessage(message, sender, sendResponse) {
    const { type } = message || {};
    if (type === 'addCapture') return addCaptureMessage(message, sender, sendResponse);
    if (type === 'pageMeta') return pageMetaMessage(message, sender, sendResponse);
    if (offscreenEvents.has(type)) return offscreenEvent(offscreenEvents.get(type), message, sender);
    return popupRequest(type, message, sender, sendResponse);
  }

  /** runtime.onConnect: the popup's 'ui' port for live card and job updates. */
  function onConnect(port) {
    if (port.name !== 'ui') return;
    if (!((port.sender && port.sender.url) || '').startsWith(chrome.runtime.getURL('popup/'))) {
      port.disconnect();
      return;
    }
    port.onMessage.addListener((m) => {
      if (m && m.type === 'subscribe' && typeof m.tabId === 'number') hub.subscribe(port, m.tabId);
    });
  }

  return { onMessage, onConnect };
}
