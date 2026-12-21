// Tests for background/offscreen-host.js: chrome.offscreen where it exists,
// a hidden iframe in the background page where it doesn't (Firefox).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOffscreenHost, OFFSCREEN_PATH } from '../background/offscreen-host.js';
import { sleep } from './helpers/async.js';

const getURL = (p) => 'moz-extension://uuid/' + p;

/** A fake chrome.offscreen recording its calls. createDocument fails once for reasons listed in failFor. */
function fakeOffscreen(failFor = []) {
  const calls = [];
  let open = false;
  return {
    calls,
    hasDocument: async () => open,
    createDocument: async (o) => {
      calls.push(['create', o.url, o.reasons.join('+')]);
      if (failFor.includes(o.reasons.join('+'))) throw new Error('bad reason');
      open = true;
    },
    closeDocument: async () => { calls.push(['close']); open = false; },
  };
}

/** A fake document whose iframes fire 'load' when appended (or never, with hold). */
function fakeDocument({ hold = false } = {}) {
  const frames = [];
  const body = {
    appendChild(el) {
      el.isConnected = true;
      frames.push(el);
      if (!hold) queueMicrotask(() => el.listeners.load && el.listeners.load());
      return el;
    },
  };
  return {
    frames,
    body,
    createElement(tag) {
      assert.equal(tag, 'iframe');
      const el = {
        tag, src: '', isConnected: false, listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        remove() { this.isConnected = false; frames.splice(frames.indexOf(this), 1); },
      };
      return el;
    },
  };
}

test('the offscreen page path', () => {
  assert.equal(OFFSCREEN_PATH, 'offscreen/offscreen.html');
});

test('with chrome.offscreen: opens the document with BLOBS and WORKERS', async () => {
  const off = fakeOffscreen();
  const host = createOffscreenHost({ offscreen: off, getURL });
  assert.equal(await host.has(), false);
  await host.open();
  assert.equal(await host.has(), true);
  assert.deepEqual(off.calls, [['create', 'offscreen/offscreen.html', 'BLOBS+WORKERS']]);
  await host.close();
  assert.equal(await host.has(), false);
});

test('with chrome.offscreen: falls back to WORKERS when BLOBS is refused', async () => {
  const off = fakeOffscreen(['BLOBS+WORKERS']);
  await createOffscreenHost({ offscreen: off, getURL }).open();
  assert.deepEqual(off.calls.map((c) => c[2]), ['BLOBS+WORKERS', 'WORKERS']);
});

test('with chrome.offscreen: open when already open does nothing', async () => {
  const off = fakeOffscreen();
  const host = createOffscreenHost({ offscreen: off, getURL });
  await host.open();
  await host.open();
  assert.equal(off.calls.length, 1);
});

test('without chrome.offscreen: loads the page in a hidden iframe and waits for it', async () => {
  const doc = fakeDocument();
  const host = createOffscreenHost({ document: doc, getURL });
  assert.equal(await host.has(), false);
  await host.open();
  assert.equal(doc.frames.length, 1);
  assert.equal(doc.frames[0].src, 'moz-extension://uuid/offscreen/offscreen.html');
  assert.equal(doc.frames[0].hidden, true);
  assert.equal(await host.has(), true);
});

test('without chrome.offscreen: open is not done until the iframe has loaded', async () => {
  const doc = fakeDocument({ hold: true });
  const host = createOffscreenHost({ document: doc, getURL });
  let done = false;
  const p = host.open().then(() => { done = true; });
  await sleep(10);
  assert.equal(done, false);
  doc.frames[0].listeners.load();
  await p;
  assert.equal(done, true);
});

test('without chrome.offscreen: two opens at once make one iframe', async () => {
  const doc = fakeDocument();
  const host = createOffscreenHost({ document: doc, getURL });
  await Promise.all([host.open(), host.open()]);
  assert.equal(doc.frames.length, 1);
});

test('without chrome.offscreen: close removes the iframe, and open makes a new one', async () => {
  const doc = fakeDocument();
  const host = createOffscreenHost({ document: doc, getURL });
  await host.open();
  await host.close();
  assert.equal(doc.frames.length, 0);
  assert.equal(await host.has(), false);
  await host.open();
  assert.equal(doc.frames.length, 1);
});

test('neither chrome.offscreen nor a document: open says why', async () => {
  await assert.rejects(createOffscreenHost({ getURL }).open(), /no offscreen API and no document/);
});
