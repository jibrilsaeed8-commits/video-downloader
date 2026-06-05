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
      source: partial.source || 'youtube',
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

  // ─── Parse ytInitialPlayerResponse from inline scripts ────────────────────

  function readPlayerResponse() {
    // Primary approach: brace-balanced extraction for ytInitialPlayerResponse
    var marker = /var\s+ytInitialPlayerResponse\s*=\s*\{/;
    var scripts = document.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var text = scripts[i].textContent || '';
      var m = marker.exec(text);
      if (m) {
        var braceIdx = m.index + m[0].length - 1; // index of the opening '{'
        var raw = extractBalancedJson(text, braceIdx);
        if (raw) {
          var parsed = parseJsonLoose(raw);
          if (parsed) return parsed;
        }
      }
    }

    return null;
  }

  // ─── Process streamingData ────────────────────────────────────────────────

  function processPlayerResponse(pr) {
    if (!pr) return;

    var videoDetails = pr.videoDetails || {};
    var videoId = videoDetails.videoId || '';
    var streamingData = pr.streamingData;

    if (!streamingData) return; // member-only / age-restricted / paywalled

    // Live HLS
    if (streamingData.hlsManifestUrl) {
      sendEntry({
        url: streamingData.hlsManifestUrl,
        kind: 'hls',
        source: 'youtube',
        pageTitle: document.title + ' - HLS (live)',
      });
    }

    // Muxed + adaptive formats
    var allFormats = [];
    if (Array.isArray(streamingData.formats)) {
      allFormats = allFormats.concat(streamingData.formats);
    }
    if (Array.isArray(streamingData.adaptiveFormats)) {
      allFormats = allFormats.concat(streamingData.adaptiveFormats);
    }

    allFormats.forEach(function (fmt) {
      if (!fmt) return;

      var itag = fmt.itag || '';
      var qualityLabel = fmt.qualityLabel || '';
      var mimeType = (fmt.mimeType || '').split(';')[0];

      if (fmt.url) {
        // Clear URL — directly downloadable (no cipher)
        var title = document.title + ' - ' +
          (qualityLabel || 'audio') +
          ' (itag ' + itag + ')';
        sendEntry({
          url: fmt.url,
          kind: 'progressive',
          source: 'youtube',
          pageTitle: title,
        });
      } else if (fmt.signatureCipher || fmt.cipher) {
        // Ciphered stream — cannot be downloaded without running the JS player
        var cipherUrl = 'youtube://ciphered/' + videoId + '/' + itag;
        var cipherTitle = 'YouTube ciphered stream — itag ' + itag +
          (qualityLabel ? ' ' + qualityLabel : '');
        sendEntry({
          url: cipherUrl,
          kind: 'ciphered',
          source: 'youtube',
          pageTitle: cipherTitle,
          note: 'YouTube ciphered streams require running their JS player\'s ' +
            'signature decipher. Use yt-dlp from the command line for these.',
        });
      }
      // formats with neither url nor cipher (e.g. DRM-only) are silently skipped
    });
  }

  // ─── Main extraction entry point ──────────────────────────────────────────

  function runExtraction() {
    try {
      var pr = readPlayerResponse();
      processPlayerResponse(pr);
    } catch (_) {
      // Any parsing failure — swallow silently
    }
  }

  // ─── SPA awareness: YouTube fires yt-navigate-finish on navigation ─────────

  document.addEventListener('yt-navigate-finish', function () {
    runExtraction();
  });

  // ─── Initial run ──────────────────────────────────────────────────────────

  runExtraction();
})();
