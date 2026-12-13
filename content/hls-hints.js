// Finds HLS playlist URLs named in page scripts (e.g. a player's list of
// qualities). Classic content script, loaded before content.js, which sends
// what it finds to the service worker as "hint" captures: hints only add
// qualities to a stream card that already exists, never a card of their own.
(function () {
  'use strict';

  /** Only this much script text is read, so huge inline JSON can't stall a page. */
  const MAX_SCAN_CHARS = 2_000_000;

  // Absolute http(s) URL whose path ends in .m3u8 (the next character is not a
  // path character), with an optional query.
  const M3U8_URL = /https?:\/\/[^\s"'<>\\]+?\.m3u8(?![\w.\-/%~+=@:])(?:\?[^\s"'<>\\]*)?/gi;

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
    M3U8_URL.lastIndex = 0;
    let m;
    while (found.length < max && (m = M3U8_URL.exec(plain))) {
      if (!found.includes(m[0])) found.push(m[0]);
    }
    return found;
  }

  findM3u8Urls.MAX_SCAN_CHARS = MAX_SCAN_CHARS;
  globalThis.vdlFindM3u8Urls = findM3u8Urls;
})();
