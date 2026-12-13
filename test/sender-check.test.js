import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFromServiceWorker } from '../offscreen/sender-check.js';

const SW = 'chrome-extension://abc/background/service_worker.js';

test('the offscreen page only takes orders from the service worker', () => {
  assert.equal(isFromServiceWorker({ id: 'abc', url: SW }, SW, 'abc'), true);
  // A content script on a web page.
  assert.equal(isFromServiceWorker({ id: 'abc', url: 'https://evil.test/', tab: { id: 3 } }, SW, 'abc'), false);
  // The popup.
  assert.equal(isFromServiceWorker({ id: 'abc', url: 'chrome-extension://abc/popup/popup.html' }, SW, 'abc'), false);
  // Another extension, even at the same path.
  assert.equal(isFromServiceWorker({ id: 'zzz', url: SW }, SW, 'abc'), false);
  assert.equal(isFromServiceWorker(null, SW, 'abc'), false);
});
