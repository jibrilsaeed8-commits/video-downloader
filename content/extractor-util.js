// Helpers shared by the site extractors (youtube.js, vimeo.js). Classic content
// script, listed before them in the same manifest entry; the extractors call
// it through globalThis.vdlExtractor.
(function () {
  'use strict';

  /**
   * Sends one extractor capture to the service worker. Anything missing from
   * `partial` gets a default; `defaultSource` names the site.
   */
  function sendEntry(partial, defaultSource) {
    var entry = {
      url: partial.url || '',
      kind: partial.kind || 'progressive',
      contentType: partial.contentType != null ? partial.contentType : null,
      contentLength: partial.contentLength != null ? partial.contentLength : null,
      pageUrl: partial.pageUrl || location.href,
      pageTitle: partial.pageTitle || document.title,
      source: partial.source || defaultSource,
      extractor: true,
    };
    if (partial.note != null) entry.note = partial.note;
    // Card metadata (see background/sources.js)
    ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height', 'bitrateKbps',
      'container', 'group', 'ciphered', 'captions'].forEach(function (k) {
      if (partial[k] != null) entry[k] = partial[k];
    });
    try {
      chrome.runtime.sendMessage({ type: 'addCapture', entry: entry });
    } catch (_) {
      // Extension reloaded — swallow
    }
  }

  /** The `{ ... }` object that starts at text[startIdx], or null if it never closes. */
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

  globalThis.vdlExtractor = {
    sendEntry: sendEntry,
    extractBalancedJson: extractBalancedJson,
    parseJsonLoose: parseJsonLoose,
  };
})();
