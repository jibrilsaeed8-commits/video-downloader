(function () {
  'use strict';

  // ─── Helpers ──────────────────────────────────────────────────────────────

  function sendEntry(partial) {
    var entry = {
      url: partial.url || '',
      kind: partial.kind || 'progressive',
      contentType: partial.contentType != null ? partial.contentType : null,
      contentLength: partial.contentLength != null ? partial.contentLength : null,
      pageUrl: partial.pageUrl || location.href,
      pageTitle: partial.pageTitle || document.title,
      source: partial.source || 'vimeo',
      extractor: true,
    };
    if (partial.note != null) entry.note = partial.note;
    ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height', 'bitrateKbps',
      'container', 'group'].forEach(function (k) {
      if (partial[k] != null) entry[k] = partial[k];
    });
    try {
      chrome.runtime.sendMessage({ type: 'addCapture', entry: entry });
    } catch (_) {
      // Extension reloaded — swallow
    }
  }

  function extractFromScripts(regex, group) {
    if (group == null) group = 1;
    var scripts = document.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var text = scripts[i].textContent || '';
      var m = regex.exec(text);
      if (m && m[group]) return m[group];
    }
    return null;
  }

  function extractBalancedJson(text, startIdx) {
    if (text[startIdx] !== '{') return null;
    var depth = 0;
    var inStr = false;
    var esc = false;
    for (var i = startIdx; i < text.length; i++) {
      var c = text[i];
      if (esc) { esc = false; continue; }
      if (inStr) {
        if (c === '\\') { esc = true; continue; }
        if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return text.slice(startIdx, i + 1); }
    }
    return null;
  }

  function parseJsonLoose(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  /** Vimeo thumbs: {"640": url, "960": url, base: url} → closest to 640. */
  function pickThumb(thumbs) {
    if (!thumbs || typeof thumbs !== 'object') return null;
    if (thumbs['640']) return thumbs['640'];
    var best = null, bestD = Infinity;
    Object.keys(thumbs).forEach(function (k) {
      var w = parseInt(k, 10);
      if (!isNaN(w) && Math.abs(w - 640) < bestD) { bestD = Math.abs(w - 640); best = thumbs[k]; }
    });
    return best || thumbs.base || null;
  }

  // ─── Emit streams from a parsed config ────────────────────────────────────

  function emitFromConfig(config) {
    if (!config || !config.request || !config.request.files) return;
    var files = config.request.files;
    var video = config.video || {};
    var meta = {
      videoId: video.id != null ? String(video.id) : null,
      title: video.title || null,
      thumbnail: pickThumb(video.thumbs),
      duration: typeof video.duration === 'number' ? video.duration : null,
    };
    function withMeta(o) {
      for (var k in meta) if (meta[k] != null) o[k] = meta[k];
      return o;
    }

    // Progressive streams
    var progressive = files.progressive;
    if (Array.isArray(progressive)) {
      progressive.forEach(function (f) {
        if (!f || !f.url) return;
        sendEntry(withMeta({
          url: f.url,
          kind: 'progressive',
          source: 'vimeo',
          pageTitle: document.title + (f.height ? ' - ' + f.height + 'p' : ''),
          width: f.width || null,
          height: f.height || null,
          group: 'av',
          container: 'MP4',
        }));
      });
    }

    // HLS stream — pick first non-null CDN
    var hls = files.hls;
    if (hls && hls.cdns && typeof hls.cdns === 'object') {
      var hlsKeys = Object.keys(hls.cdns);
      for (var i = 0; i < hlsKeys.length; i++) {
        var cdn = hls.cdns[hlsKeys[i]];
        if (cdn && cdn.url) {
          sendEntry(withMeta({
            url: cdn.url,
            kind: 'hls',
            source: 'vimeo',
            pageTitle: document.title + ' - HLS',
          }));
          break;
        }
      }
    }

    // DASH stream — pick first non-null CDN
    var dash = files.dash;
    if (dash && dash.cdns && typeof dash.cdns === 'object') {
      var dashKeys = Object.keys(dash.cdns);
      for (var j = 0; j < dashKeys.length; j++) {
        var dashCdn = dash.cdns[dashKeys[j]];
        if (dashCdn && dashCdn.url) {
          sendEntry(withMeta({
            url: dashCdn.url,
            kind: 'dash',
            source: 'vimeo',
            pageTitle: document.title + ' - DASH',
          }));
          break;
        }
      }
    }
  }

  // ─── Strategy 1: parse playerConfig from inline scripts ───────────────────

  function tryInlineScripts() {
    var marker = /playerConfig\s*=\s*\{/;
    var scripts = document.querySelectorAll('script');
    var raw = null;
    for (var i = 0; i < scripts.length; i++) {
      var text = scripts[i].textContent || '';
      var m = marker.exec(text);
      if (m) {
        var braceIdx = m.index + m[0].length - 1; // index of the opening '{'
        raw = extractBalancedJson(text, braceIdx);
        if (raw) break;
      }
    }
    if (!raw) return false;
    var config = parseJsonLoose(raw);
    if (!config) return false;
    emitFromConfig(config);
    return true;
  }

  // ─── Strategy 2: ask the MAIN-world bridge (vimeo-main.js) ────────────────

  function tryPostMessageBridge() {
    window.postMessage({ source: 'vdl-vimeo-req' }, '*');
  }

  window.addEventListener('message', function (e) {
    if (
      e.source !== window ||
      !e.data ||
      e.data.source !== 'vdl-vimeo' ||
      !e.data.config
    ) return;
    emitFromConfig(e.data.config);
  });

  // ─── Strategy 3: fetch /config for player.vimeo.com embeds ───────────────

  function tryFetchConfig() {
    var m = location.pathname.match(/^\/video\/(\d+)/);
    if (!m) return;
    var videoId = m[1];
    var configUrl = 'https://player.vimeo.com/video/' + videoId + '/config';
    fetch(configUrl, { credentials: 'include' })
      .then(function (r) {
        if (!r.ok) return null;
        return r.json();
      })
      .then(function (config) {
        if (config) emitFromConfig(config);
      })
      .catch(function () {
        // CORS or network failure — network sniffer will catch the playback request
      });
  }

  // ─── Main extraction entry point ──────────────────────────────────────────

  function runExtraction() {
    var found = tryInlineScripts();
    tryPostMessageBridge();
    if (!found && location.hostname === 'player.vimeo.com') {
      tryFetchConfig();
    }
  }

  // ─── SPA awareness ────────────────────────────────────────────────────────

  window.addEventListener('popstate', function () {
    runExtraction();
  });

  // Watch for <title> changes (Vimeo SPA may change title without popstate)
  var lastTitle = document.title;
  var titleObserver = new MutationObserver(function () {
    var t = document.title;
    if (t !== lastTitle) {
      lastTitle = t;
      runExtraction();
    }
  });
  var titleEl = document.querySelector('title');
  titleObserver.observe(titleEl || document.head || document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'vdl.rescan') runExtraction();
  });

  // ─── Initial run ──────────────────────────────────────────────────────────

  runExtraction();
})();
