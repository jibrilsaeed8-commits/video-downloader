(function () {
  'use strict';

  // ─── Dedup set ────────────────────────────────────────────────────────────
  const SEEN_CAP = 2000;
  const seen = new Map(); // url → what the sent capture had: { duration, refused }

  // ─── URL filter ──────────────────────────────────────────────────────────
  function isValidUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;
    if (
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('javascript:')
    ) return false;
    return true;
  }

  // ─── Page thumbnail (poster → og:image → twitter:image) ───────────────────
  function metaContent(sel) {
    const m = document.querySelector(sel);
    return m && m.content ? m.content : null;
  }
  function pageThumb(el) {
    if (el && el.poster) return el.poster;
    return metaContent('meta[property="og:image"]') || metaContent('meta[name="twitter:image"]');
  }
  function durationOf(el) {
    return el && el.tagName === 'VIDEO' && isFinite(el.duration) && el.duration > 0 ? el.duration : null;
  }
  /** The picture size of the file `url`, when `el` is playing that very file. */
  function sizeOf(el, url) {
    if (!el || el.tagName !== 'VIDEO' || el.currentSrc !== url || !(el.videoWidth > 0 && el.videoHeight > 0)) return {};
    return { width: el.videoWidth, height: el.videoHeight };
  }

  // ─── Videos the browser refuses (no codec for them, as in some Linux browsers) ───
  // Such a video ends up without a source, and with <source> children even
  // currentSrc may be empty. A healthy one is in that state too, for a moment,
  // while it picks its source; so the state has to last. The refusal can come
  // long after the last scan (a slow server, an index at the end of the file):
  // the error event asks for a new one.
  const NETWORK_NO_SOURCE = 3;
  const REFUSED_MS = 1000;
  const noSource = new WeakMap(); // video → { key, refused }

  /**
   * The addresses `el` asks for. Not currentSrc: it can be left over from an
   * earlier video. A player that empties src to stop a clip asks for nothing,
   * though the src property then gives the page's own address.
   */
  function candidateUrls(el) {
    const asked = (node) => (node.getAttribute('src') || '').trim() ? node.src : '';
    const urls = el.getAttribute('src') !== null ? [asked(el)] : Array.from(el.querySelectorAll('source'), asked);
    return [...new Set(urls)].filter((u) => isValidUrl(u) && !/\s/.test(u));
  }

  /**
   * The addresses of a video the browser refused, else none. For a video that
   * is without a source right now, a scan follows if that lasts.
   */
  function refusedUrls(el) {
    if (el.networkState !== NETWORK_NO_SOURCE) { noSource.delete(el); return []; }
    const urls = candidateUrls(el);
    if (!urls.length) { noSource.delete(el); return []; }
    const key = urls.join(' ');
    const known = noSource.get(el);
    if (known && known.key === key) return known.refused ? urls : [];
    const state = { key, refused: false };
    noSource.set(el, state);
    setTimeout(function () {
      if (noSource.get(el) !== state) return;
      // Loading after all. Forget the state, so that a later refusal counts afresh.
      if (el.networkState !== NETWORK_NO_SOURCE) { noSource.delete(el); return; }
      state.refused = true;
      throttledScan();
    }, REFUSED_MS);
    return [];
  }

  // ─── Send a URL to the service worker ────────────────────────────────────
  // Re-sent once when its duration becomes known, and once when the browser
  // turns out to refuse it; the SW merges the fields.
  function sendUrl(url, el, refused = false) {
    if (!isValidUrl(url)) return;
    const duration = durationOf(el);
    const prev = seen.get(url);
    if (prev && (prev.duration || duration == null) && (prev.refused || !refused)) return;
    if (seen.size >= SEEN_CAP) seen.clear();
    seen.set(url, { duration: duration != null || Boolean(prev && prev.duration), refused: refused || Boolean(prev && prev.refused) });
    try {
      chrome.runtime.sendMessage({
        type: 'addCapture',
        entry: {
          url,
          kind: 'progressive',
          contentType: null,
          contentLength: null,
          pageUrl: location.href,
          pageTitle: document.title,
          source: 'dom',
          extractor: false,
          thumbnail: pageThumb(el),
          duration,
          ...sizeOf(el, url),
          ...(refused ? { unplayable: true } : {}),
        },
      }).catch(() => {});
    } catch (_) {
      // Extension may be reloaded — swallow silently
    }
  }

  // ─── Main video: the largest visible <video> ─────────────────────────────
  let lastMain = '';
  /**
   * video → the address of the last clip that really loaded in it, if it has
   * one. Kept for every video, because one that is hidden or small while it
   * loads may be the main one when its player stops it.
   */
  const loadedClip = new WeakMap();

  /**
   * The address of `el`'s clip; several, with a space between them (an address
   * has none), when any of them may be the video. A player may stop a clip by
   * giving it an address that is no video (null, about:blank, '#', a missing
   * file): the clip that loaded before is then still the one to offer.
   */
  function mainAddress(el) {
    const current = isValidUrl(el.currentSrc) ? el.currentSrc : null;
    if (durationOf(el) != null) return current;
    const refused = refusedUrls(el);
    const loaded = el.networkState === NETWORK_NO_SOURCE ? loadedClip.get(el) : null;
    if (loaded) return [...new Set([loaded, ...refused])].join(' ');
    return refused.length ? refused.join(' ') : current;
  }

  function reportMainVideo() {
    let best = null;
    let bestArea = 0;
    document.querySelectorAll('video').forEach(function (v) {
      const r = v.getBoundingClientRect();
      const area = Math.max(0, r.width) * Math.max(0, r.height);
      if (area > bestArea) { best = v; bestArea = area; }
    });
    if (!best) return;
    const mainVideo = { src: mainAddress(best), duration: durationOf(best), area: Math.round(bestArea) };
    const key = JSON.stringify(mainVideo);
    if (key === lastMain) return;
    lastMain = key;
    try {
      chrome.runtime.sendMessage({ type: 'pageMeta', mainVideo }).catch(() => {});
    } catch (_) { /* extension reloaded */ }
  }

  // ─── Scan all video/source elements ──────────────────────────────────────
  function scanDom() {
    const elements = document.querySelectorAll('video, source');
    elements.forEach(function (el) {
      if (el.tagName === 'VIDEO') {
        // A length means it loaded; a live stream's is Infinity.
        if (el.duration > 0) loadedClip.set(el, isValidUrl(el.currentSrc) ? el.currentSrc : null);
        // currentSrc is the resolved URL the browser chose from <source> children
        if (el.currentSrc) sendUrl(el.currentSrc, el);
        // Also check the src attribute/property directly
        if (el.src) sendUrl(el.src, el);
        for (const url of refusedUrls(el)) sendUrl(url, el, true);
      } else if (el.tagName === 'SOURCE') {
        // el.src getter returns absolute URL (resolved against <base> if any)
        if (el.src) sendUrl(el.src, el.closest('video'));
      }
    });
    reportMainVideo();
  }

  // ─── Throttle (leading + trailing) ───────────────────────────────────────
  function throttle(fn, delay) {
    let lastRun = 0;
    let timer = null;
    return function () {
      const now = Date.now();
      const remaining = delay - (now - lastRun);
      if (remaining <= 0) {
        // Leading edge — fire immediately
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        lastRun = now;
        fn();
      } else {
        // Trailing edge — schedule for the end of the window
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
          lastRun = Date.now();
          timer = null;
          fn();
        }, remaining);
      }
    };
  }

  const throttledScan = throttle(scanDom, 500);

  // ─── MutationObserver ────────────────────────────────────────────────────
  const observer = new MutationObserver(function () {
    throttledScan();
  });

  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src'],
  });

  // MAIN-world src-setter hook lives in page-hook.js (manifest "world": "MAIN").

  // ─── Listen for MAIN-world hook messages ─────────────────────────────────
  window.addEventListener('message', function (e) {
    if (
      e.source === window &&
      e.data &&
      e.data.source === 'vdl-hook' &&
      typeof e.data.url === 'string'
    ) {
      // The hook sees the value as the script wrote it, often relative: resolve it.
      let url;
      try { url = new URL(e.data.url, document.baseURI).href; } catch (_) { return; }
      sendUrl(url);
    }
  });

  // Duration becomes known at loadedmetadata (doesn't bubble: use capture).
  document.addEventListener('loadedmetadata', function (e) {
    if (e.target && e.target.tagName === 'VIDEO') scanDom();
  }, true);

  // A video or <source> that failed (doesn't bubble either): the browser may
  // have refused it, and no other event or page change need follow.
  document.addEventListener('error', function (e) {
    if (e.target && (e.target.tagName === 'VIDEO' || e.target.tagName === 'SOURCE')) throttledScan();
  }, true);

  // ─── Stream playlists named in page scripts (hints) ──────────────────────
  // Sent as hint captures: the service worker probes them, and they only add
  // qualities to a stream card of the same length; they never make a card.
  const hintSeen = new Set();

  function scanScripts() {
    for (const url of globalThis.vdlScanScripts()) {
      if (hintSeen.has(url)) continue;
      hintSeen.add(url);
      try {
        chrome.runtime.sendMessage({
          type: 'addCapture',
          entry: {
            url,
            kind: 'hls',
            source: 'script',
            hint: true,
            pageUrl: location.href,
            pageTitle: document.title,
            extractor: false,
          },
        }).catch(() => {});
      } catch (_) {
        // Extension may be reloaded — swallow silently
      }
    }
  }

  // ─── Force detection (popup → SW → every frame) ──────────────────────────
  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'vdl.rescan') {
      seen.clear();
      hintSeen.clear();
      lastMain = '';
      scanDom();
      scanScripts();
    }
  });

  // ─── Initial DOM scan ────────────────────────────────────────────────────
  // Runs at document_start, so scan again once the DOM is parsed.
  scanDom();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      scanDom();
      scanScripts();
    }, { once: true });
  } else {
    scanScripts();
  }
})();
