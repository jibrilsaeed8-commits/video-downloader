import { test } from 'node:test';
import assert from 'node:assert/strict';

// offscreen.js registers its listener on import, so a stand-in `chrome` must
// exist first. Only what the module touches at load time and in the
// synchronous replies below is stubbed.
const listeners = [];
const EXTENSION_ID = 'test-extension-id';
const base = 'chrome-extension://' + EXTENSION_ID + '/';
globalThis.chrome = {
  runtime: {
    id: EXTENSION_ID,
    getURL: (path) => base + path,
    onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage: () => Promise.resolve(),
  },
};

await import('../offscreen/offscreen.js');

const fromBackground = { id: EXTENSION_ID, url: base + 'background/service_worker.js' };

/** Call the listener once; returns what it returned and what it replied (synchronously). */
function send(message, sender = fromBackground) {
  const replies = [];
  const returned = listeners[0](message, sender, (r) => replies.push(r));
  return { returned, replies };
}

test('offscreen.js loads and registers exactly one message listener', () => {
  assert.equal(listeners.length, 1);
});

test('a message from anyone but the background gets no reply', () => {
  const fromPage = { id: EXTENSION_ID, url: 'https://example.com/', tab: { id: 1 } };
  assert.deepEqual(send({ type: 'hls.status' }, fromPage), { returned: false, replies: [] });
  const fromOther = { id: 'other-extension', url: 'chrome-extension://other-extension/background/service_worker.js' };
  assert.deepEqual(send({ type: 'hls.status' }, fromOther), { returned: false, replies: [] });
});

test('the Firefox event page is accepted as the background', () => {
  const eventPage = { id: EXTENSION_ID, url: base + 'background/background.html' };
  assert.deepEqual(send({ type: 'hls.status' }, eventPage), { returned: false, replies: [{ ok: true, active: [] }] });
});

test('synchronous replies keep their shape and return false', () => {
  assert.deepEqual(send({ type: 'hls.status' }), { returned: false, replies: [{ ok: true, active: [] }] });
  assert.deepEqual(send({ type: 'hls.cancel', requestId: 'none' }), { returned: false, replies: [{ ok: true }] });
  assert.deepEqual(send({ type: 'rec.stop', requestId: 'none' }), { returned: false, replies: [{ ok: true }] });
  assert.deepEqual(send({ type: 'hls.revoke', blobUrl: 'https://not-a-blob/' }), { returned: false, replies: [{ ok: true }] });
  assert.deepEqual(send({ type: 'no.such.type' }), { returned: false, replies: [] });
});

test('only thumb.grab keeps the reply channel open, and replies later', async () => {
  let reply;
  const replied = new Promise((resolve) => { reply = resolve; });
  // An address fetch() rejects at once, so no request leaves the test.
  const returned = listeners[0]({ type: 'thumb.grab', kind: 'dash', url: 'not a url', key: '0/0/0' }, fromBackground, reply);
  assert.equal(returned, true);
  assert.deepEqual(await replied, { ok: true, dataUrl: null });
});

test('bad requests are refused without starting work', () => {
  assert.deepEqual(send({ type: 'file.download', requestId: 'f1', url: 42 }),
    { returned: false, replies: [{ ok: false, error: 'bad file.download request' }] });
  assert.deepEqual(send({ type: 'rec.start', requestId: 'r1' }),
    { returned: false, replies: [{ ok: false, error: 'bad rec.start request' }] });
  assert.deepEqual(send({ type: 'thumb.grab', kind: 'dash', url: 'https://x/a.mpd' }),
    { returned: false, replies: [{ ok: false, dataUrl: null }] });
  assert.deepEqual(send({ type: 'hls.status' }), { returned: false, replies: [{ ok: true, active: [] }] });
});
