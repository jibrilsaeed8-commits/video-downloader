/**
 * Installs the stub `chrome` (chrome-stub-sw.js) as a module side effect, so
 * a module that imports this before background/service_worker.js has the
 * stub in place when the worker's module first evaluates.
 */

import { installChromeStub } from './chrome-stub-sw.js';

export const stub = installChromeStub();

// A tab the worker knew before it was stopped: restore() brings it back.
stub.chrome.storage.session.data['captures:3'] = [{
  id: 'restored', url: 'https://cdn.example.com/old.mp4', kind: 'progressive', contentType: 'video/mp4',
  contentLength: null, foundAt: 1, pageUrl: null, pageTitle: null, source: 'network', extractor: false,
  thumbnail: 'https://cdn.example.com/old.jpg',
}];

/**
 * True once any promise callback has run since this module evaluated. Still
 * false in a module that evaluates later in the same synchronous step.
 */
export let microtaskRan = false;
queueMicrotask(() => { microtaskRan = true; });
