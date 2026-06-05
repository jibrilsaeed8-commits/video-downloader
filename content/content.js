(function () {
  'use strict';

  // ─── Dedup set ────────────────────────────────────────────────────────────
  const SEEN_CAP = 2000;
  const seen = new Set();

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

  // ─── Send a URL to the service worker ────────────────────────────────────
  function sendUrl(url) {
    if (!isValidUrl(url)) return;
    if (seen.has(url)) return;
    if (seen.size >= SEEN_CAP) seen.clear();
    seen.add(url);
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
        },
      });
    } catch (_) {
      // Extension may be reloaded — swallow silently
    }
  }

  // ─── Scan all video/source elements ──────────────────────────────────────
  function scanDom() {
    const elements = document.querySelectorAll('video, source');
    elements.forEach(function (el) {
      if (el.tagName === 'VIDEO') {
        // currentSrc is the resolved URL the browser chose from <source> children
        if (el.currentSrc) sendUrl(el.currentSrc);
        // Also check the src attribute/property directly
        if (el.src) sendUrl(el.src);
      } else if (el.tagName === 'SOURCE') {
        // el.src getter returns absolute URL (resolved against <base> if any)
        if (el.src) sendUrl(el.src);
      }
    });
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

  // ─── MAIN-world hook for HTMLMediaElement.prototype.src setter ────────────
  const HOOK_SOURCE = `(function () {
  try {
    var proto = HTMLMediaElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'src');
    if (!desc || !desc.set) return;
    var origSet = desc.set;
    var origGet = desc.get;
    Object.defineProperty(proto, 'src', {
      set: function (value) {
        try { window.postMessage({ source: 'vdl-hook', url: String(value) }, '*'); } catch (_) {}
        return origSet.call(this, value);
      },
      get: function () { return origGet.call(this); },
      configurable: true,
      enumerable: true
    });
  } catch (e) { /* ignore */ }
})();`;

  try {
    const script = document.createElement('script');
    script.textContent = HOOK_SOURCE;
    (document.documentElement || document.head).appendChild(script);
    script.remove();
  } catch (_) {
    // CSP may block inline scripts — swallow silently
  }

  // ─── Listen for MAIN-world hook messages ─────────────────────────────────
  window.addEventListener('message', function (e) {
    if (
      e.source === window &&
      e.data &&
      e.data.source === 'vdl-hook' &&
      typeof e.data.url === 'string'
    ) {
      sendUrl(e.data.url);
    }
  });

  // ─── Initial DOM scan ────────────────────────────────────────────────────
  scanDom();
})();
