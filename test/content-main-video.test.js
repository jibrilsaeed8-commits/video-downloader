import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { captureFromMessage } from '../background/capture-intake.js';
import { buildSources } from '../background/sources.js';
import { cap, ctx } from './helpers/sources-fixture.js';

const code = fs.readFileSync(new URL('../content/content.js', import.meta.url), 'utf8');
const [NO_SOURCE, LOADING] = [3, 2];
const A = 'https://v.test/a.mp4';
const B = 'https://v.test/b.mp4';
const PAGE = 'https://site.test/watch';

/** What getAttribute('src') gives: an empty attribute reads as '', while the src property then gives the page's own address. */
const srcAttribute = (el) => () => (el.src === PAGE ? '' : el.src || null);

/** A <video> as content.js reads it. */
function video(o = {}) {
  const v = {
    tagName: 'VIDEO', src: '', currentSrc: '', poster: '', duration: NaN, videoWidth: 0, videoHeight: 0,
    networkState: NO_SOURCE, sources: [], width: 640, height: 360, ...o,
  };
  v.getBoundingClientRect = () => ({ width: v.width, height: v.height });
  v.querySelectorAll = () => v.sources;
  v.getAttribute = srcAttribute(v);
  v.sources = v.sources.map((src) => ({ tagName: 'SOURCE', src, closest: () => v }));
  for (const s of v.sources) s.getAttribute = srcAttribute(s);
  return v;
}

/** Run content.js in a page with these videos; `wait(ms)` moves its clock. */
function page(videos) {
  const p = { sent: [], events: {}, now: 1000, timers: [] };
  const run = (fn, ms) => { const t = { fn, at: p.now + ms }; p.timers.push(t); return t; };
  vm.runInNewContext(code, {
    chrome: { runtime: { sendMessage: async (m) => { p.sent.push(JSON.parse(JSON.stringify(m))); }, onMessage: { addListener: (fn) => { p.message = fn; } } } },
    document: {
      title: 'Page', readyState: 'complete', baseURI: 'https://site.test/', documentElement: {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? videos : videos.flatMap((v) => [v, ...v.sources])),
      addEventListener: (type, fn) => { p.events[type] = fn; },
    },
    window: { addEventListener() {} },
    location: { href: PAGE },
    MutationObserver: class { constructor(fn) { p.mutated = fn; } observe() {} },
    vdlScanScripts: () => [],
    setTimeout: run, clearTimeout: (t) => { p.timers = p.timers.filter((x) => x !== t); },
    Date: { now: () => p.now }, URL, isFinite,
  });
  p.wait = (ms) => {
    const end = p.now + ms;
    for (;;) {
      const next = p.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      p.timers = p.timers.filter((t) => t !== next);
      p.now = next.at;
      next.fn();
    }
    p.now = end;
  };
  p.mains = () => p.sent.filter((m) => m.type === 'pageMeta').map((m) => m.mainVideo);
  p.refused = () => p.sent.filter((m) => m.type === 'addCapture' && m.entry.unplayable).map((m) => m.entry.url);
  return p;
}

test('every <source> the browser refused is named as the main video\'s address', () => {
  const p = page([video({ sources: [A, B, 'blob:https://site.test/1', 'data:video/mp4,x'] })]);
  assert.deepEqual(p.mains().map((m) => m.src), [null]);
  p.wait(3000);
  assert.deepEqual(p.mains().map((m) => m.src), [null, A + ' ' + B]);
  assert.deepEqual(p.refused(), [A, B]);
  const sent = p.sent.length;
  p.mutated();
  p.wait(3000);
  assert.equal(p.sent.length, sent, 'nothing is sent twice');
});

test('a refused src is known even when no load event ever comes', () => {
  const v = video({ src: A });
  const p = page([v]);
  v.currentSrc = A; // the browser picks it after the script inserted the element and the page was scanned
  p.wait(3000);
  assert.equal(p.mains().at(-1).src, A);
  assert.deepEqual(p.refused(), [A]);
});

test('a video refused only after a slow answer is found, though it was loading when its second was up', () => {
  for (const o of [{ src: A }, { sources: [A] }]) {
    const v = video(o);
    const p = page([v]); // scanned as the script inserts it: no currentSrc yet
    Object.assign(v, { networkState: LOADING, currentSrc: A });
    p.wait(2500);
    assert.deepEqual(p.refused(), []);
    v.networkState = NO_SOURCE;
    p.events.error({ target: v.sources[0] || v });
    p.wait(3000);
    assert.equal(p.mains().at(-1).src, A);
    assert.deepEqual(p.refused(), [A]);
  }
});

test('a video still loading at the last scan of a quiet page is marked once the browser refuses it', () => {
  const v = video({ src: A, currentSrc: A, networkState: LOADING });
  const p = page([v]);
  p.wait(300);
  v.networkState = NO_SOURCE;
  p.events.error({ target: v });
  p.wait(3000);
  assert.deepEqual(p.refused(), [A]);
});

test('a first <source> that fails changes nothing when the next one plays; a broken image asks for no scan', () => {
  const v = video({ sources: [A, B], networkState: LOADING, currentSrc: A });
  const p = page([v]);
  p.wait(1000);
  v.networkState = NO_SOURCE; // for a moment, between two sources
  p.events.error({ target: v.sources[0] });
  p.wait(400);
  Object.assign(v, { networkState: LOADING, currentSrc: B });
  p.wait(5000);
  assert.deepEqual(p.refused(), []);
  v.networkState = NO_SOURCE;
  p.events.error({ target: { tagName: 'IMG' } });
  p.wait(5000);
  assert.deepEqual(p.refused(), []);
});

test('a video that plays is reported exactly as before, though it had no source for a moment', () => {
  const v = video({ sources: [A, B] });
  const p = page([v]);
  p.wait(300);
  Object.assign(v, { networkState: LOADING, currentSrc: A, duration: 12, videoWidth: 640, videoHeight: 360 });
  p.events.loadedmetadata({ target: v });
  p.wait(5000);
  assert.deepEqual(p.mains().map((m) => [m.src, m.duration]), [[null, null], [A, 12]]);
  assert.deepEqual(p.refused(), []);
});

test('a clip that played and was then stopped with an empty src stays the main video, and is not refused', () => {
  for (const o of [{ src: A }, { sources: [A] }]) {
    for (const empty of [(v) => { v.src = PAGE; }, (v) => { for (const s of [v, ...v.sources]) if (s.src) s.src = PAGE; }]) {
      const v = video({ ...o, networkState: LOADING, currentSrc: A, duration: 9 });
      const p = page([v]);
      p.wait(2000);
      empty(v);
      Object.assign(v, { networkState: NO_SOURCE, duration: NaN });
      p.mutated();
      p.wait(3000);
      assert.deepEqual(p.mains().map((m) => m.src), [A, A]);
      assert.deepEqual(p.refused(), []);
    }
  }
});

test('a clip that played stays the main video however its player stops it', () => {
  // [src attribute, address it gives]: null, about:blank, a space, '#', and a next file that is missing
  const stops = [['null', 'https://site.test/null'], ['about:blank', 'about:blank'], [' ', PAGE], ['#', PAGE + '#'], [B, B]];
  for (const [attribute, address] of stops) {
    const v = video({ src: A, networkState: LOADING, currentSrc: A, duration: 9 });
    const p = page([v]);
    p.wait(2000);
    Object.assign(v, { src: address, duration: NaN, getAttribute: () => attribute });
    p.mutated();
    p.wait(100);
    Object.assign(v, { currentSrc: address, networkState: NO_SOURCE });
    p.events.error({ target: v });
    p.wait(3000);
    p.mutated(); // the page changes afterwards
    p.wait(3000);
    assert.ok(p.mains().at(-1).src.split(' ').includes(A), attribute + ' gave ' + p.mains().at(-1).src);
    // Another clip that loads takes its place.
    Object.assign(v, { src: B, currentSrc: B, networkState: LOADING, duration: 30, getAttribute: () => B });
    p.events.loadedmetadata({ target: v });
    p.wait(3000);
    assert.deepEqual([p.mains().at(-1).src, p.mains().at(-1).duration], [B, 30]);
  }
});

test('a clip that loaded while its video was hidden or the smaller one is remembered too', () => {
  const big = video({ src: B, currentSrc: B, networkState: LOADING, duration: 40, width: 900, height: 500 });
  const v = video({ src: A, currentSrc: A, networkState: LOADING, duration: 9 });
  const p = page([big, v]);
  p.wait(2000);
  assert.equal(p.mains().at(-1).src, B);
  Object.assign(big, { width: 0, height: 0 }); // the page's styles swap them: no event tells
  Object.assign(v, { src: 'https://site.test/null', currentSrc: 'https://site.test/null', networkState: NO_SOURCE, duration: NaN });
  p.events.error({ target: v });
  p.wait(3000);
  assert.ok(p.mains().at(-1).src.split(' ').includes(A), p.mains().at(-1).src);
});

test('a stopped live stream does not bring back the ad that played before it', () => {
  const LIVE = 'https://v.test/live';
  const v = video({ src: A, currentSrc: A, networkState: LOADING, duration: 9 });
  const p = page([v]);
  p.wait(2000);
  Object.assign(v, { src: LIVE, currentSrc: LIVE, duration: Infinity });
  p.events.loadedmetadata({ target: v });
  p.wait(2000);
  Object.assign(v, { src: 'about:blank', currentSrc: 'about:blank', networkState: NO_SOURCE, duration: NaN });
  p.events.error({ target: v });
  p.wait(3000);
  const main = p.mains().at(-1).src.split(' ');
  assert.ok(main.includes(LIVE) && !main.includes(A), main.join(' '));
});

test('an empty <source> beside a refused one is not an address', () => {
  const p = page([video({ sources: [PAGE, A] })]);
  p.wait(3000);
  assert.equal(p.mains().at(-1).src, A);
  assert.deepEqual(p.refused(), [A]);
});

test('an address left over from an earlier video is not a candidate; a stream player\'s blob gives none', () => {
  const p = page([video({ currentSrc: 'https://ads.test/ad.mp4', sources: [A] })]);
  p.wait(3000);
  assert.equal(p.mains().at(-1).src, A);
  const q = page([video({ currentSrc: 'blob:https://site.test/1', src: 'blob:https://site.test/1' })]);
  q.wait(3000);
  assert.deepEqual(q.mains().map((m) => m.src), [null]);
});

test('the mark reaches the stored capture', () => {
  assert.equal(captureFromMessage({ url: A, unplayable: true }).unplayable, true);
  assert.ok(!('unplayable' in captureFromMessage({ url: A })));
});

test('a short main video the browser refused keeps its card and comes first; other short clips are still hidden', () => {
  const clips = [
    cap({ url: 'https://ads.test/ad.mp4', duration: 10, contentLength: 9e5 }),
    cap({ url: 'https://v.test/long.mp4', duration: 300, contentLength: 9e7 }),
    cap({ url: B, duration: 10, contentLength: 9e5 }),
  ];
  const urls = (mainVideo) => {
    const r = buildSources(clips, ctx({ mainVideo }));
    return [r.sources.map((s) => s.urls[0]), r.hiddenCount];
  };
  assert.deepEqual(urls({ src: A + ' ' + B, duration: null, area: 1 }), [[B, 'https://v.test/long.mp4'], 1]);
  assert.deepEqual(urls({ src: null, duration: null, area: 1 }), [['https://v.test/long.mp4'], 2]);
  // Part of an address is no match.
  assert.deepEqual(urls({ src: B + '?x', duration: null, area: 1 }), [['https://v.test/long.mp4'], 2]);
});

test('an ad that played before a refused video does not come above it', () => {
  const clips = [
    cap({ url: A, duration: 9, contentLength: 9e7 }), // the ad, the larger file
    cap({ url: B, duration: 25, contentLength: 9e5 }),
    cap({ url: 'https://site.test/dead.mp4' }),
  ];
  const order = (src) => buildSources(clips, ctx({ mainVideo: { src, duration: null, area: 1 } })).sources.map((x) => x.urls[0]);
  assert.deepEqual(order(A + ' ' + B).slice(0, 2), [B, A]);
  assert.equal(order('https://site.test/dead.mp4 ' + A)[0], A, 'a clip comes above an address nothing is known of');
});
