import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewFrames } from '../background/preview-frames.js';
import { buildSources } from '../background/sources.js';
import { dedupKey } from '../background/media-utils.js';
import { cap, ctx } from './helpers/sources-fixture.js';
import { sleep } from './helpers/async.js';

const URL_ = 'https://v.test/clip.mp4';
const PICTURE = 'data:image/jpeg;base64,AA==';
const OFFSCREEN = 'chrome-extension://x/offscreen/offscreen.html';

let sent;
let listeners;
let answer;
const savedChrome = globalThis.chrome;
beforeEach(() => {
  sent = [];
  listeners = [];
  answer = () => ({ ok: true, dataUrl: null });
  globalThis.chrome = {
    runtime: {
      getURL: (p) => 'chrome-extension://x/' + p,
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (m) => { sent.push(m); return answer(m); },
    },
  };
});
afterEach(() => { globalThis.chrome = savedChrome; });

/** One tab with an open popup: every onChange builds the cards and asks for frames again, as the worker does. */
function tab(captures, view = {}) {
  const t = { captures, changes: 0, persists: 0, state: null };
  t.build = () => { t.state = buildSources(t.captures, ctx(view)); return t.state; };
  t.frames = createPreviewFrames({
    ensureOffscreen: async () => {},
    maybeCloseOffscreen: () => {},
    findCapture: (id, key) => t.captures.find((c) => dedupKey(c.url) === key),
    persist: () => { t.persists++; },
    onChange: () => { t.changes++; if (t.changes < 20) t.open(); },
  });
  t.open = () => t.frames.requestFrames(1, t.build().sources);
  return t;
}
const jobEnds = () => { for (const fn of listeners) fn({ type: 'hls.finished', requestId: 'j', ok: true }, { url: OFFSCREEN }); };
const thumb = 'https://v.test/poster.jpg';

test('a file card with a site thumbnail but no length or size gets them from the file, once', async () => {
  answer = () => ({ ok: true, dataUrl: null, duration: 30, width: 1280, height: 720 });
  const t = tab([cap({ url: URL_, thumbnail: thumb })]);
  t.open();
  await sleep(5);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].type, sent[0].kind, sent[0].url, sent[0].factsOnly], ['thumb.grab', 'file', URL_, true]);
  const [card] = t.state.sources;
  assert.deepEqual([card.duration, card.options[0].width, card.options[0].height], [30, 1280, 720]);
  assert.equal(t.changes, 1);
  t.open();
  await sleep(5);
  assert.equal(sent.length, 1);
});

test('no facts to be had: still only one request, also after the worker restarts', async () => {
  const captures = [cap({ url: URL_, thumbnail: thumb })];
  for (let i = 0; i < 2; i++) {
    const t = tab(captures);
    t.open();
    t.open();
    await sleep(5);
    t.open();
    await sleep(5);
    assert.equal(t.changes, 0);
  }
  assert.equal(sent.length, 1);
});

test('no request for a card that has the facts, is not an MP4/MOV, or comes from a site extractor', async () => {
  const t = tab([
    cap({ url: URL_, thumbnail: thumb, duration: 30, width: 1280, height: 720 }),
    cap({ url: 'https://v.test/a.webm', thumbnail: thumb }),
    cap({ url: 'https://v.test/yt', thumbnail: thumb, extractor: true, source: 'youtube', videoId: 'a', container: 'MP4', height: 360 }),
  ]);
  t.open();
  await sleep(5);
  assert.deepEqual(sent, []);
});

test('a broken thumbnail still gets a frame after the facts were read', async () => {
  answer = (m) => (m.factsOnly ? { ok: true, dataUrl: null } : { ok: true, dataUrl: PICTURE });
  const t = tab([cap({ url: URL_, thumbnail: thumb })]);
  t.open();
  await sleep(5);
  t.frames.requestFrames(1, t.state.sources, true);
  await sleep(5);
  assert.deepEqual(sent.map((m) => Boolean(m.factsOnly)), [true, false]);
  assert.equal(t.state.sources[0].frame, PICTURE);
});

test('a short clip whose player may still load it keeps its card; one the browser refused is judged by its length', async () => {
  answer = () => ({ ok: true, dataUrl: null, duration: 8, width: 640, height: 360 });
  const t = tab([cap({ url: URL_, thumbnail: thumb, contentLength: 9e6 })]);
  t.open();
  await sleep(5);
  assert.deepEqual([t.state.sources.length, t.state.sources[0].duration, t.state.sources[0].options[0].height], [1, null, 360]);
  // The content script finds out later that the browser refused the file.
  t.captures[0] = { ...t.captures[0], unplayable: true };
  t.open();
  await sleep(5);
  assert.deepEqual([t.state.sources.length, t.state.hiddenCount], [0, 1]);
  assert.equal(sent.length, 1);
});

test('ffmpeg busy: the facts are stored at once, and nothing is asked again and again', async () => {
  answer = () => ({ ok: true, dataUrl: null, busy: true, duration: 30, width: 1280, height: 720 });
  const t = tab([cap({ url: URL_ })]);
  t.open();
  await sleep(20);
  assert.equal(t.state.sources[0].duration, 30);
  assert.equal(t.state.sources[0].options[0].height, 720);
  assert.equal(t.changes, 1);
  // The change asks once more, this time without fetching while ffmpeg is busy.
  assert.deepEqual(sent.map((m) => Boolean(m.skipIfBusy)), [false, true]);
});

test('the picture follows when the job that kept ffmpeg busy ends', async () => {
  let busy = true;
  answer = () => (busy ? { ok: true, dataUrl: null, busy: true } : { ok: true, dataUrl: PICTURE });
  const t = tab([cap({ url: URL_ })]);
  t.open();
  await sleep(5);
  assert.equal(t.changes, 0);
  busy = false;
  for (const fn of listeners) fn({ type: 'hls.finished' }, { url: 'https://page.test/', tab: { id: 1 } }); // not from the offscreen page
  await sleep(5);
  assert.equal(t.changes, 0);
  jobEnds();
  await sleep(5);
  assert.equal(t.state.sources[0].frame, PICTURE);
  const after = [sent.length, t.changes];
  jobEnds(); // nothing waits any more
  await sleep(5);
  assert.deepEqual([sent.length, t.changes], after);
  assert.ok(listeners.length <= 1);
});

test('no picture: the facts are stored, and the card is not asked for again', async () => {
  answer = () => ({ ok: true, dataUrl: null, duration: 30, width: 1280, height: 720 });
  const t = tab([cap({ url: URL_ })]);
  t.open();
  await sleep(5);
  assert.equal(t.state.sources[0].duration, 30);
  assert.equal(sent.length, 1);
});

test('a broken thumbnail: the picture follows the job too, though only the first request was forced', async () => {
  let busy = true;
  answer = (m) => (busy && !m.factsOnly ? { ok: true, dataUrl: null, busy: true } : { ok: true, dataUrl: m.factsOnly ? null : PICTURE });
  const t = tab([cap({ url: URL_, thumbnail: thumb, duration: 30, width: 1280, height: 720 })]);
  t.frames.requestFrames(1, t.build().sources, true); // the popup says so once
  await sleep(5);
  t.open(); // any popup update while the job runs
  await sleep(5);
  assert.deepEqual(sent.map((m) => Boolean(m.skipIfBusy)), [false, true]);
  busy = false;
  jobEnds();
  await sleep(5);
  assert.equal(t.state.sources[0].frame, PICTURE);
  const after = [sent.length, t.changes];
  jobEnds(); // nothing waits any more
  await sleep(5);
  assert.deepEqual([sent.length, t.changes], after);
});

test('a card that got a site thumbnail while its picture waited asks for none', async () => {
  answer = () => ({ ok: true, dataUrl: null, busy: true });
  const t = tab([cap({ url: URL_, duration: 30, width: 1280, height: 720 })]);
  t.open();
  await sleep(5);
  t.captures[0].thumbnail = thumb;
  jobEnds();
  jobEnds();
  await sleep(5);
  assert.deepEqual([sent.length, t.changes], [1, 1]); // the first refresh found nothing to wait for
});

test('another tab reloading does not lose a waiting picture; a tab whose captures are gone is not refreshed', async () => {
  let busy = true;
  answer = () => (busy ? { ok: true, dataUrl: null, busy: true } : { ok: true, dataUrl: PICTURE });
  const t = tab([cap({ url: URL_ })]);
  t.open();
  await sleep(5);
  t.frames.forgetTried(); // some other tab was cleared
  busy = false;
  jobEnds();
  await sleep(5);
  assert.equal(t.state.sources[0].frame, PICTURE);

  busy = true;
  const closed = tab([cap({ url: URL_ })]);
  closed.open();
  await sleep(5);
  closed.captures = [];
  jobEnds();
  assert.equal(closed.changes, 0);
});

test('two tabs with the same file: each gets its picture after the job, whatever the other one shows', async () => {
  for (const other of [{ thumbnail: thumb }, {}]) {
    let busy = true;
    listeners = [];
    answer = () => (busy ? { ok: true, dataUrl: null, busy: true } : { ok: true, dataUrl: PICTURE });
    const facts = { url: URL_, duration: 30, width: 1280, height: 720 };
    const tabs = { 1: [cap(facts)], 2: [cap({ ...facts, ...other })] };
    const changes = { 1: 0, 2: 0 };
    const open = (id) => frames.requestFrames(id, buildSources(tabs[id], ctx()).sources);
    const frames = createPreviewFrames({
      ensureOffscreen: async () => {},
      maybeCloseOffscreen: () => {},
      findCapture: (id, key) => tabs[id].find((c) => dedupKey(c.url) === key),
      persist: () => {},
      onChange: (id) => { if (++changes[id] < 20) open(id); },
    });
    open(1);
    await sleep(5);
    open(2);
    await sleep(5);
    busy = false;
    jobEnds();
    await sleep(5);
    assert.equal(tabs[1][0].frame, PICTURE);
    assert.equal(tabs[2][0].frame, other.thumbnail ? undefined : PICTURE);
    const after = [sent.length, { ...changes }];
    jobEnds(); // nothing waits any more
    await sleep(5);
    assert.deepEqual([sent.length, changes], after);
  }
});
