import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecorder, deadlineSignal } from '../offscreen/live-recorder.js';

/**
 * A fake live stream: piece i (4 s) appears at t = i * 4 s; the window lists
 * the last 3. `endAt`: from then on the playlist carries ENDLIST.
 */
function fakeStream({ dur = 4, window = 3, endAt = Infinity, deadAfter = Infinity, name = 'v', init = false } = {}) {
  return {
    playlist(t) {
      if (t >= deadAfter) throw new Error('HTTP 404');
      const newest = Math.floor(Math.min(t, endAt) / (dur * 1000));
      const segs = [];
      if (init) segs.push({ init: true, url: name + 'init' });
      for (let i = Math.max(0, newest - window + 1); i <= newest; i++) segs.push({ url: name + i, duration: dur, seq: i });
      return { segments: segs, targetDuration: dur, live: t < endAt };
    },
  };
}

function harness({ video, audio = null, limits = { seconds: 1800, bytes: 1024 ** 3 }, idleMs, startAt = 0, startWindow } = {}) {
  let t = startAt;
  const parts = [];
  const progress = [];
  const streams = { v: video, a: audio };
  const ctrl = new AbortController();
  const rec = createRecorder({
    videoUrl: 'v', audioUrl: audio ? 'a' : null, limits, idleMs, startWindow,
    signal: ctrl.signal,
    now: () => t,
    sleep: async (ms) => { t += ms; await new Promise((r) => setImmediate(r)); },
    fetchPlaylist: async (url) => streams[url].playlist(t),
    fetchPiece: async (seg) => new TextEncoder().encode(seg.url + ';'),
    joinPart: async ({ video: v, audio: a, n }) => new Blob([await v.text(), '|', a ? await a.text() : '', '#' + n]),
    onProgress: (p) => progress.push(p),
    onPart: async ({ part, blob, last }) => parts.push({ part, last, text: await blob.text() }),
  });
  return { rec, parts, progress, ctrl, time: () => t, advance: (ms) => { t += ms; } };
}

test('records new pieces across refreshes without duplicates, then ENDLIST saves one last part', async () => {
  const h = harness({ video: fakeStream({ endAt: 20_000 }) });
  const r = await h.rec.done;
  assert.equal(h.parts.length, 1);
  assert.deepEqual(h.parts[0], { part: 1, last: true, text: 'v0;v1;v2;v3;v4;v5;|#1' });
  assert.equal(r.parts, 1);
});

test('the first fetch starts at the live edge (up to 30 s)', async () => {
  const video = fakeStream({ window: 20, endAt: 100_000 });
  const h = harness({ video, startAt: 100_000 }); // the stream already ended: one fetch, ENDLIST
  await h.rec.done;
  assert.equal(h.parts[0].text, 'v19;v20;v21;v22;v23;v24;v25;|#1'); // 7 × 4 s = 28 s ≤ 30
});

test('a part limit cuts parts, each sent as it is made', async () => {
  const h = harness({ video: fakeStream({ endAt: 40_000 }), limits: { seconds: 8, bytes: 1e9 } });
  await h.rec.done;
  assert.ok(h.parts.length >= 3);
  assert.deepEqual(h.parts.map((p) => p.part), h.parts.map((_, i) => i + 1));
  assert.ok(h.parts.slice(0, -1).every((p) => !p.last));
  assert.equal(h.parts.at(-1).last, true);
  assert.equal(h.parts[0].text, 'v0;v1;|#1');
  const all = h.parts.map((p) => p.text.split('|')[0]).join('');
  assert.equal(all, 'v0;v1;v2;v3;v4;v5;v6;v7;v8;v9;v10;');
});

test('stop flushes what was recorded', async () => {
  const h = harness({ video: fakeStream() });
  setTimeout(() => h.rec.stop(), 5);
  const r = await h.rec.done;
  assert.equal(h.parts.length, 1);
  assert.equal(h.parts[0].last, true);
  assert.ok(r.bytes > 0);
});

test('60 s without new pieces ends the recording with what it has', async () => {
  const h = harness({ video: fakeStream({ deadAfter: 9_000 }) });
  await h.rec.done;
  assert.equal(h.parts.length, 1);
  assert.equal(h.parts[0].text.split('|')[0], 'v0;v1;v2;');
  assert.ok(h.time() >= 60_000 && h.time() < 80_000);
});

test('nothing recorded rejects', async () => {
  const h = harness({ video: fakeStream({ deadAfter: 0 }) });
  await assert.rejects(h.rec.done, /Nothing was recorded/);
});

test('the init segment starts every part', async () => {
  const h = harness({ video: fakeStream({ endAt: 16_000, init: true }), limits: { seconds: 8, bytes: 1e9 } });
  await h.rec.done;
  assert.ok(h.parts.length >= 2);
  assert.ok(h.parts.every((p) => p.text.startsWith('vinit;')));
});

test('separate audio cuts at the video time', async () => {
  const h = harness({
    video: fakeStream({ endAt: 24_000 }),
    audio: fakeStream({ endAt: 24_000, dur: 2, window: 6, name: 'a' }),
    limits: { seconds: 8, bytes: 1e9 },
  });
  await h.rec.done;
  const [v, a] = h.parts[0].text.split('|');
  assert.equal(v, 'v0;v1;');
  assert.equal(a.replace(/#\d+$/, ''), 'a0;a1;a2;a3;');
});

test('progress reports seconds, bytes and part', async () => {
  const h = harness({ video: fakeStream({ endAt: 20_000 }) });
  await h.rec.done;
  const last = h.progress.at(-1);
  assert.ok(last.seconds >= 20 && last.bytes > 0 && last.part === 1);
});

test('abort rejects without saving', async () => {
  const h = harness({ video: fakeStream() });
  setTimeout(() => h.ctrl.abort(), 5);
  await assert.rejects(h.rec.done, (e) => e.name === 'AbortError');
  assert.equal(h.parts.length, 0);
});

test('uneven audio and video pieces stay aligned over many parts (no drift)', async () => {
  const VD = 6.006, AD = 6.016;
  const h = harness({
    video: fakeStream({ dur: VD, endAt: 1_300_000, window: 5 }),
    audio: fakeStream({ dur: AD, endAt: 1_300_000, window: 5, name: 'a' }),
    limits: { seconds: 60, bytes: 1e12 },
  });
  await h.rec.done;
  assert.ok(h.parts.length >= 15, 'parts: ' + h.parts.length);
  for (const p of h.parts.slice(0, -1)) {
    const [v, a] = p.text.split('|');
    const lastV = Math.max(...[...v.matchAll(/v(\d+);/g)].map((m) => +m[1]));
    const lastA = Math.max(...[...a.matchAll(/a(\d+);/g)].map((m) => +m[1]));
    const drift = Math.abs((lastA + 1) * AD - (lastV + 1) * VD);
    assert.ok(drift <= AD / 2 + 1e-6, `part ${p.part}: audio ends ${drift.toFixed(2)} s from the video`);
  }
});

test('a dead audio playlist does not stop parts being cut', async () => {
  const h = harness({
    video: fakeStream({ endAt: 400_000 }),
    audio: fakeStream({ dur: 2, window: 6, name: 'a', deadAfter: 20_000 }),
    limits: { seconds: 8, bytes: 1e12 },
  });
  await h.rec.done;
  const counts = h.parts.map((p) => (p.text.split('|')[0].match(/v\d+;/g) || []).length);
  assert.ok(Math.max(...counts) <= 20, 'a part held ' + Math.max(...counts) + ' video pieces');
});

test('deadlineSignal aborts after the deadline, or with its parent', async () => {
  const d = deadlineSignal(null, 20);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(d.signal.aborted, true);
  const parent = new AbortController();
  const e = deadlineSignal(parent.signal, 10_000);
  parent.abort();
  assert.equal(e.signal.aborted, true);
  e.clear();
  const f = deadlineSignal(null, 10);
  f.clear();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.signal.aborted, false);
});

test('a stream whose init segment changes starts a new part with the new init', async () => {
  // Pieces 0-2 play with initA, 3 on with initB.
  const video = {
    playlist(t) {
      const newest = Math.min(5, Math.floor(t / 4000));
      const segs = [];
      for (let i = Math.max(0, newest - 2); i <= newest; i++) {
        if (i === Math.max(0, newest - 2) || i === 3) segs.push({ init: true, url: i < 3 ? 'initA' : 'initB' });
        segs.push({ url: 'v' + i, duration: 4, seq: i });
      }
      return { segments: segs, targetDuration: 4, live: newest < 5 };
    },
  };
  const h = harness({ video });
  await h.rec.done;
  assert.deepEqual(h.parts.map((p) => p.text), ['initA;v0;v1;v2;|#1', 'initB;v3;v4;v5;|#2']);
});

test('a stream that restarts its numbering keeps recording', async () => {
  // Pieces 0-3, then the stream restarts: r0, r1, r2 numbered from 0 again.
  const video = {
    playlist(t) {
      const tick = Math.floor(t / 4000);
      const list = tick <= 3
        ? [...Array(tick + 1).keys()].slice(-3).map((i) => ({ url: 'v' + i, duration: 4, seq: i }))
        : [...Array(Math.min(3, tick - 3)).keys()].map((i) => ({ url: 'r' + i, duration: 4, seq: i }));
      return { segments: list, targetDuration: 4, live: tick < 6 };
    },
  };
  const h = harness({ video });
  await h.rec.done;
  assert.equal(h.parts.map((p) => p.text.split('|')[0]).join(''), 'v0;v1;v2;v3;r0;r1;r2;');
});

test('startWindow Infinity records the whole listed window (record from the start)', async () => {
  const video = fakeStream({ window: 20, endAt: 100_000 });
  const h = harness({ video, startAt: 100_000, startWindow: Infinity });
  await h.rec.done;
  assert.equal(h.parts[0].text.split('|')[0], [...Array(20).keys()].map((i) => 'v' + (i + 6) + ';').join(''));
});

test('separate audio whose init changes cuts the part there, so new audio plays with its new init', async () => {
  // Audio pieces 0-2 play with aInitA, 3 on with aInitB. Video keeps one init.
  const video = fakeStream({ endAt: 20_000, init: true });
  const audio = {
    playlist(t) {
      const newest = Math.min(5, Math.floor(t / 4000));
      const segs = [];
      for (let i = Math.max(0, newest - 2); i <= newest; i++) {
        if (i === Math.max(0, newest - 2) || i === 3) segs.push({ init: true, url: i < 3 ? 'aInitA' : 'aInitB' });
        segs.push({ url: 'a' + i, duration: 4, seq: i });
      }
      return { segments: segs, targetDuration: 4, live: newest < 5 };
    },
  };
  const h = harness({ video, audio });
  await h.rec.done;
  assert.deepEqual(h.parts.map((p) => p.text), [
    'vinit;v0;v1;v2;|aInitA;a0;a1;a2;#1',
    'vinit;v3;v4;v5;|aInitB;a3;a4;a5;#2',
  ]);
});

test('nothing recorded names the last playlist error', async () => {
  const video = { playlist() { throw new Error('This live stream has no clock to find its newest piece'); } };
  const h = harness({ video });
  await assert.rejects(h.rec.done, /^Error: Nothing was recorded: This live stream has no clock/);
});
