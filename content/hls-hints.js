// Finds HLS playlist URLs named in page scripts (e.g. a player's list of
// qualities). Classic content script, loaded before content.js, which sends
// what it finds to the service worker as "hint" captures: hints only add
// qualities to a stream card that already exists, never a card of their own.
(function () {
  'use strict';

  /** Only this much script text is read, so huge inline JSON can't stall a page. */
  const MAX_SCAN_CHARS = 2_000_000;

  // Runs of characters that can be part of a URL (quotes, whitespace, angle
  // brackets and backslashes end one). Inside a run that mentions .m3u8, scan
  // tokens left to right: a scheme starts a URL (the latest one wins, so
  // "a.mp4,https://b/x.m3u8" gives the second URL), and a path ending in .m3u8
  // (the next character is not a path character, optional query) ends it.
  // One pass over the text: no backtracking on long runs.
  const RUN = /[^\s"'<>\\]+/g;
  const TOKEN = /https?:\/\/|\.m3u8(?![\w.\-/%~+=@:])(?:\?[^,]*)?/gi;

  /**
   * @param {string} text  script text
   * @param {number} [max=20]  most URLs to return
   * @returns {string[]} distinct URLs, first-seen order
   */
  function findM3u8Urls(text, max = 20) {
    if (typeof text !== 'string' || !text) return [];
    const plain = text.slice(0, MAX_SCAN_CHARS)
      .replace(/\\\//g, '/')            // JSON-escaped slashes: https:\/\/…
      .replace(/\\u0026/gi, '&')        // JSON-escaped ampersands
      .replace(/&amp;/gi, '&');         // HTML-escaped ampersands
    const found = [];
    RUN.lastIndex = 0;
    let run;
    while (found.length < max && (run = RUN.exec(plain))) {
      const r = run[0];
      if (!/\.m3u8/i.test(r)) continue;
      TOKEN.lastIndex = 0;
      let start = -1;
      let t;
      while (found.length < max && (t = TOKEN.exec(r))) {
        if (t[0].charAt(0) !== '.') { start = t.index; continue; }
        if (start < 0) continue;
        const url = r.slice(start, t.index + t[0].length);
        start = -1;
        if (!found.includes(url)) found.push(url);
      }
    }
    return found;
  }

  /**
   * Playlist URLs named in the page's inline scripts. Only scripts that
   * mention .m3u8 are read, and only up to MAX_SCAN_CHARS of them.
   * @returns {string[]}
   */
  function scanScripts() {
    const parts = [];
    let length = 0;
    for (const s of document.querySelectorAll('script:not([src])')) {
      if (length >= MAX_SCAN_CHARS) break;
      const t = s.textContent || '';
      if (!/\.m3u8/i.test(t)) continue;
      parts.push(t);
      length += t.length;
    }
    return parts.length ? findM3u8Urls(parts.join('\n')) : [];
  }

  globalThis.vdlFindM3u8Urls = findM3u8Urls;
  globalThis.vdlScanScripts = scanScripts;
})();
