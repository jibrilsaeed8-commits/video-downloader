(function () {
  'use strict';

  // ─── Dedup set ────────────────────────────────────────────────────────────
  const SEEN_CAP = 2000;
  const seen = new Map(); // url → whether the sent capture had a duration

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

  // ─── Send a URL to the service worker ────────────────────────────────────
  // Re-sent once when its duration becomes known; the SW merges the fields.
  function sendUrl(url, el) {
    if (!isValidUrl(url)) return;
    const duration = durationOf(el);
    const prev = seen.get(url);
    if (prev !== undefined && (prev || duration == null)) return;
    if (seen.size >= SEEN_CAP) seen.clear();
    seen.set(url, duration != null);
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
        },
      }).catch(() => {});
    } catch (_) {
      // Extension may be reloaded — swallow silently
    }
  }

  // ─── Main video: the largest visible <video> ─────────────────────────────
  let lastMain = '';
  function reportMainVideo() {
    let best = null;
    let bestArea = 0;
    document.querySelectorAll('video').forEach(function (v) {
      const r = v.getBoundingClientRect();
      const area = Math.max(0, r.width) * Math.max(0, r.height);
      if (area > bestArea) { best = v; bestArea = area; }
    });
    if (!best) return;
    const src = isValidUrl(best.currentSrc) ? best.currentSrc : null;
    const mainVideo = { src, duration: durationOf(best), area: Math.round(bestArea) };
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
        // currentSrc is the resolved URL the browser chose from <source> children
        if (el.currentSrc) sendUrl(el.currentSrc, el);
        // Also check the src attribute/property directly
        if (el.src) sendUrl(el.src, el);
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

  // ─── Stream playlists named in page scripts (hints) ──────────────────────
  // Sent as hint captures: the service worker probes them, and they only add
  // qualities to a stream card of the same length; they never make a card.
  const hintSeen = new Set();

  function scanScripts() {
    const find = globalThis.vdlFindM3u8Urls;
    if (typeof find !== 'function') return;
    const cap = find.MAX_SCAN_CHARS || 2000000;
    const parts = [];
    let length = 0;
    for (const s of document.querySelectorAll('script:not([src])')) {
      if (length >= cap) break;
      const t = s.textContent || '';
      if (!/\.m3u8/i.test(t)) continue;
      parts.push(t);
      length += t.length;
    }
    if (!parts.length) return;
    for (const url of find(parts.join('\n'))) {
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
