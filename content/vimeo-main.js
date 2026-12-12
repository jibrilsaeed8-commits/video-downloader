/**
 * vimeo-main.js — MAIN-world bridge for vimeo.js (declared in manifest.json
 * with "world": "MAIN"). Posts window.playerConfig to the isolated world on
 * load and whenever vimeo.js asks for it.
 */
(function () {
  'use strict';
  function post() {
    try {
      var c = window.playerConfig || null;
      if (c) window.postMessage({ source: 'vdl-vimeo', config: c }, '*');
    } catch (_) { /* ignore */ }
  }
  window.addEventListener('message', function (e) {
    if (e.source === window && e.data && e.data.source === 'vdl-vimeo-req') post();
  });
  post();
})();
