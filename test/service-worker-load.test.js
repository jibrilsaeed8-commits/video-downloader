// Loads background/service_worker.js against a stub `chrome` and checks the
// wiring that only exists in the worker: which listeners it adds while the
// module first evaluates (MV3 drops events for listeners added later), and
// that each kind of message still reaches the right part of the worker.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installChromeStub } from './helpers/chrome-stub-sw.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every listener the worker must add synchronously at load, in this order. */
const EXPECTED_AT_LOAD = [
  'webRequest.onResponseStarted',
  'tabs.onRemoved',
  'webNavigation.onCommitted',
  'webNavigation.onHistoryStateUpdated',
  'downloads.onChanged',
  'notifications.onClicked',
  'notifications.onClosed',
  'storage.onChanged',
  'runtime.onMessage',
  'runtime.onConnect',
];

let stub;
let atLoad;

before(async () => {
  stub = installChromeStub();
  // A tab the worker knew before it was stopped: restore() brings it back.
  stub.chrome.storage.session.data['captures:3'] = [{
    id: 'restored', url: 'https://cdn.example.com/old.mp4', kind: 'progressive', contentType: 'video/mp4',
    contentLength: null, foundAt: 1, pageUrl: null, pageTitle: null, source: 'network', extractor: false,
    thumbnail: 'https://cdn.example.com/old.jpg',
  }];
  await import('../background/service_worker.js');
  atLoad = stub.registrations.map((r) => r.event);
});

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await wait(10);
  }
  assert.fail('timed out waiting for ' + what);
}

function popupSender() {
  return { url: stub.EXTENSION_ORIGIN + 'popup/popup.html' };
}

function send(message, sender) {
  const replies = [];
  const [onMessage] = stub.listeners('runtime.onMessage');
  const returned = onMessage(message, sender, (r) => replies.push(r));
  return { returned, replies };
}

function fakePort(name, sender) {
  const port = {
    name, sender, sent: [], disconnected: false, onMessageListeners: [],
    postMessage(m) { port.sent.push(m); },
    disconnect() { port.disconnected = true; },
    onMessage: { addListener: (fn) => port.onMessageListeners.push(fn) },
    onDisconnect: { addListener() {} },
  };
  return port;
}

test('every listener is added synchronously at load, in order', () => {
  assert.deepEqual(atLoad, EXPECTED_AT_LOAD);
  const webRequest = stub.registrations.find((r) => r.event === 'webRequest.onResponseStarted');
  assert.deepEqual(webRequest.extra, [
    { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] },
    ['responseHeaders'],
  ]);
});

test('no listener is added later, once restore and rehydrate have run', async () => {
  await wait(50);
  assert.deepEqual(stub.registrations.map((r) => r.event), EXPECTED_AT_LOAD);
});

test('restored tabs are reported changed once restore has run', async () => {
  await until(() => stub.chrome.action.badgeText[3] === '1', 'badge of the restored tab');
});

test('popup requests are answered asynchronously; other senders are ignored', async () => {
  const fromPopup = send({ type: 'getSettings' }, popupSender());
  assert.equal(fromPopup.returned, true);
  await until(() => fromPopup.replies.length, 'getSettings reply');
  assert.equal(fromPopup.replies[0].ok, true);
  assert.equal(typeof fromPopup.replies[0].settings, 'object');

  const fromPage = send({ type: 'getSettings' }, { url: 'https://example.com/', tab: { id: 1 } });
  assert.equal(fromPage.returned, false);
  await wait(20);
  assert.deepEqual(fromPage.replies, []);
});

test('offscreen-only events from any other sender are dropped', () => {
  const r = send({ type: 'hls.progress', requestId: 'x' }, popupSender());
  assert.equal(r.returned, false);
  assert.deepEqual(r.replies, []);
});

test('a content-script capture is answered at once, stored, and reaches a subscribed popup', async () => {
  const sender = { url: 'https://example.com/watch', tab: { id: 7, title: 'Watch', favIconUrl: null } };
  const r = send({
    type: 'addCapture',
    entry: { url: 'https://cdn.example.com/video.mp4', contentType: 'video/mp4', thumbnail: 'https://cdn.example.com/t.jpg' },
  }, sender);
  assert.equal(r.returned, false);
  assert.equal(r.replies.length, 1);
  assert.equal(r.replies[0].ok, true);
  assert.equal(typeof r.replies[0].id, 'string');

  const bad = send({ type: 'addCapture', entry: {} }, sender);
  assert.equal(bad.returned, false);
  assert.deepEqual(bad.replies, [{ ok: false, error: 'tabId and url required' }]);

  const meta = send({ type: 'pageMeta', mainVideo: { src: 'https://cdn.example.com/video.mp4', area: 10 } }, sender);
  assert.equal(meta.returned, false);
  assert.deepEqual(meta.replies, [{ ok: true }]);

  const session = stub.chrome.storage.session.data;
  await until(() => (session['captures:7'] || []).length === 1, 'captures:7 persisted');
  assert.equal(session['captures:7'][0].url, 'https://cdn.example.com/video.mp4');
  await until(() => session['meta:7'], 'meta:7 persisted');
  await until(() => stub.chrome.action.badgeText[7] === '1', 'badge shows one card');

  const [onConnect] = stub.listeners('runtime.onConnect');
  const port = fakePort('ui', popupSender());
  onConnect(port);
  assert.equal(port.disconnected, false);
  port.onMessageListeners.forEach((fn) => fn({ type: 'subscribe', tabId: 7 }));
  await until(() => port.sent.some((m) => m.type === 'snapshot'), 'snapshot');
  const snapshot = port.sent.find((m) => m.type === 'snapshot');
  assert.equal(snapshot.sources.length, 1);
  assert.deepEqual(snapshot.jobs, []);
});

test('a ui port from outside the popup is disconnected', () => {
  const [onConnect] = stub.listeners('runtime.onConnect');
  const port = fakePort('ui', { url: 'https://example.com/' });
  onConnect(port);
  assert.equal(port.disconnected, true);
  assert.deepEqual(port.onMessageListeners, []);
});
