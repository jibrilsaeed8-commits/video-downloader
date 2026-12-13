import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  takeNew, partFull, audioCutCount, refreshDelayMs, PART_SECONDS, PART_BYTES, START_WINDOW_SECONDS,
} from '../offscreen/live-track.js';

const pieces = (from, n, dur = 4) => Array.from({ length: n }, (_, i) => ({ url: 'p' + (from + i), duration: dur, seq: from + i }));

test('limits match the spec', () => {
  assert.equal(PART_SECONDS, 1800);
  assert.equal(PART_BYTES, 1024 ** 3);
  assert.equal(START_WINDOW_SECONDS, 30);
});

test('first fetch takes only the newest pieces covering up to 30 s', () => {
  const st = { lastSeq: null };
  const r = takeNew(st, pieces(0, 10));
  assert.deepEqual(r.fresh.map((s) => s.seq), [3, 4, 5, 6, 7, 8, 9]); // 28 s
  assert.equal(r.missed, 0);
  assert.equal(st.lastSeq, 9);
});

test('first fetch takes at least one piece even when it is longer than the window', () => {
  const r = takeNew({ lastSeq: null }, pieces(0, 3, 40));
  assert.deepEqual(r.fresh.map((s) => s.seq), [2]);
});

test('the same window twice adds nothing; an advanced window adds only the new pieces', () => {
  const st = { lastSeq: null };
  takeNew(st, pieces(0, 10));
  assert.deepEqual(takeNew(st, pieces(0, 10)).fresh, []);
  assert.deepEqual(takeNew(st, pieces(2, 10)).fresh.map((s) => s.seq), [10, 11]);
  assert.equal(st.lastSeq, 11);
});

test('a window that jumped past unseen pieces counts them as missed', () => {
  const st = { lastSeq: 9 };
  const r = takeNew(st, pieces(15, 3));
  assert.deepEqual(r.fresh.map((s) => s.seq), [15, 16, 17]);
  assert.equal(r.missed, 5);
});

test('init: the last init segment before the first fresh piece', () => {
  const list = [{ init: true, url: 'i1' }, ...pieces(0, 2), { init: true, url: 'i2' }, ...pieces(2, 2)];
  const st = { lastSeq: 2 };
  assert.equal(takeNew(st, list).init.url, 'i2');
  assert.equal(takeNew({ lastSeq: 0 }, list).init.url, 'i1');
  assert.equal(takeNew({ lastSeq: null }, pieces(0, 2)).init, null);
});

test('partFull at 30 minutes or 1 GB', () => {
  assert.equal(partFull({ seconds: 1800, bytes: 0 }), true);
  assert.equal(partFull({ seconds: 10, bytes: 1024 ** 3 }), true);
  assert.equal(partFull({ seconds: 10, bytes: 10 }), false);
  assert.equal(partFull({ seconds: 8, bytes: 0 }, { seconds: 8, bytes: 1e9 }), true);
});

test('audioCutCount: audio pieces that end (to the nearest half piece) by the cut time', () => {
  const a = [0, 2, 4, 6].map((start) => ({ start, duration: 2 }));
  assert.equal(audioCutCount(a, 4), 2);
  assert.equal(audioCutCount(a, 4.9), 2);
  assert.equal(audioCutCount(a, 5.1), 3);
  assert.equal(audioCutCount(a, 99), 4);
  assert.equal(audioCutCount([{ start: 10, duration: 2 }], 4), 0);
});

test('refresh every half target duration, 1-6 s', () => {
  assert.equal(refreshDelayMs(2), 1000);
  assert.equal(refreshDelayMs(4), 2000);
  assert.equal(refreshDelayMs(20), 6000);
  assert.equal(refreshDelayMs(0), 1000);
});

test('takeNew: a stream that restarts its numbering is taken again, not ignored', () => {
  const st = { lastSeq: 500 };
  const r = takeNew(st, [{ url: 'r0', seq: 0, duration: 4 }, { url: 'r1', seq: 1, duration: 4 }, { url: 'r2', seq: 2, duration: 4 }]);
  assert.deepEqual(r.fresh.map((s) => s.url), ['r0', 'r1', 'r2']);
  assert.equal(r.missed, 0);
  assert.equal(st.lastSeq, 2);
});

test('takeNew: a playlist a little behind (a stale copy) is not a restart', () => {
  const st = { lastSeq: 10 };
  const r = takeNew(st, [{ url: 'a', seq: 7, duration: 4 }, { url: 'b', seq: 8, duration: 4 }, { url: 'c', seq: 9, duration: 4 }]);
  assert.equal(r.fresh.length, 0);
  assert.equal(st.lastSeq, 10);
});

test('takeNew: each new piece carries the init segment it plays with', () => {
  const r = takeNew({ lastSeq: null }, [
    { init: true, url: 'initA' }, { url: 's0', seq: 0, duration: 4 }, { url: 's1', seq: 1, duration: 4 },
    { init: true, url: 'initB' }, { url: 's2', seq: 2, duration: 4 },
  ]);
  assert.deepEqual(r.fresh.map((s) => s.map && s.map.url), ['initA', 'initA', 'initB']);
});
