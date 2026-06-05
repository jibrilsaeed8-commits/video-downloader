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

  // ─── Emit streams from a parsed config ────────────────────────────────────

  function emitFromConfig(config) {
    if (!config || !config.request || !config.request.files) return;
    var files = config.request.files;

    // Progressive streams
    var progressive = files.progressive;
    if (Array.isArray(progressive)) {
      progressive.forEach(function (f) {
        if (!f || !f.url) return;
        sendEntry({
          url: f.url,
          kind: 'progressive',
          source: 'vimeo',
          pageTitle: document.title + (f.height ? ' - ' + f.height + 'p' : ''),
        });
      });
    }

    // HLS stream — pick first non-null CDN
    var hls = files.hls;
    if (hls && hls.cdns && typeof hls.cdns === 'object') {
      var hlsKeys = Object.keys(hls.cdns);
      for (var i = 0; i < hlsKeys.length; i++) {
        var cdn = hls.cdns[hlsKeys[i]];
        if (cdn && cdn.url) {
          sendEntry({
            url: cdn.url,
            kind: 'hls',
            source: 'vimeo',
            pageTitle: document.title + ' - HLS',
          });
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
          sendEntry({
            url: dashCdn.url,
            kind: 'dash',
            source: 'vimeo',
            pageTitle: document.title + ' - DASH',
          });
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

  // ─── Strategy 2: postMessage bridge to MAIN world ─────────────────────────

  var _bridgeDone = false;

  function tryPostMessageBridge() {
    if (_bridgeDone) return;
    _bridgeDone = true;

    var BRIDGE_SOURCE = '(function(){' +
      'try{' +
      'var c=window.playerConfig||null;' +
      'window.postMessage({source:"vdl-vimeo",config:c},"*");' +
      '}catch(e){}' +
      '})();';

    try {
      var s = document.createElement('script');
      s.textContent = BRIDGE_SOURCE;
      (document.documentElement || document.head).appendChild(s);
      s.remove();
    } catch (_) {
      // CSP blocked — give up
    }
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
    _bridgeDone = false;
    runExtraction();
  });

  // Watch for <title> changes (Vimeo SPA may change title without popstate)
  var lastTitle = document.title;
  var titleObserver = new MutationObserver(function () {
    var t = document.title;
    if (t !== lastTitle) {
      lastTitle = t;
      _bridgeDone = false;
      runExtraction();
    }
  });
  titleObserver.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  // ─── Initial run ──────────────────────────────────────────────────────────

  runExtraction();
})();
