/**
 * page-hook.js — runs in the page's MAIN world at document_start (declared in
 * manifest.json with "world": "MAIN"), so page CSP can't block it the way it
 * blocks an injected inline <script>.
 *
 * Reports URLs assigned to HTMLMediaElement.prototype.src by page JS.
 * content.js (isolated world) receives them via window.postMessage.
 */
(function () {
  'use strict';
  try {
    var proto = HTMLMediaElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'src');
    if (!desc || !desc.set || desc.set.__vdlHooked) return;
    var origSet = desc.set;
    var origGet = desc.get;
    var hookedSet = function (value) {
      try { window.postMessage({ source: 'vdl-hook', url: String(value) }, '*'); } catch (_) {}
      return origSet.call(this, value);
    };
    hookedSet.__vdlHooked = true;
    Object.defineProperty(proto, 'src', {
      set: hookedSet,
      get: function () { return origGet.call(this); },
      configurable: true,
      enumerable: desc.enumerable,
    });
  } catch (_) { /* ignore */ }
})();
