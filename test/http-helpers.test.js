import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hostOf, rangeHeader, contentRangeTotal, contentRangeStartsAt, readChunks, joinChunks, readCapped,
} from '../offscreen/http-helpers.js';

/** A response-like object whose body yields the given chunks and records cancel(). */
function body(chunks) {
  const state = { cancelled: false, reads: 0 };
  let i = 0;
  const res = {
    body: {
      getReader: () => ({
        read: async () => { state.reads++; return i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }; },
        cancel: async () => { state.cancelled = true; },
      }),
    },
  };
  return { res, state };
}
const u8 = (...n) => Uint8Array.from(n);

test('hostOf: hostname of http(s) URLs only, null otherwise', () => {
  assert.equal(hostOf('https://cdn.example.com/a/b.mp4?x=1'), 'cdn.example.com');
  assert.equal(hostOf('http://Example.COM:8080/x'), 'example.com');
  assert.equal(hostOf('https://example.com./x'), 'example.com.');
  assert.equal(hostOf('blob:https://example.com/uuid'), null);
  assert.equal(hostOf('data:text/plain,hi'), null);
  assert.equal(hostOf('ftp://example.com/'), null);
  assert.equal(hostOf('not a url'), null);
  assert.equal(hostOf(''), null);
  assert.equal(hostOf(undefined), null);
});

test('rangeHeader: inclusive byte range from offset and length', () => {
  assert.equal(rangeHeader(0, 1), 'bytes=0-0');
  assert.equal(rangeHeader(0, 4096), 'bytes=0-4095');
  assert.equal(rangeHeader(100, 50), 'bytes=100-149');
});

test('contentRangeTotal: the size after the slash, null when absent or unknown', () => {
  assert.equal(contentRangeTotal('bytes 0-0/12345'), 12345);
  assert.equal(contentRangeTotal('bytes 0-0/12345  '), 12345);
  assert.equal(contentRangeTotal('bytes */777'), 777);
  assert.equal(contentRangeTotal('bytes 0-0/*'), null);
  assert.equal(contentRangeTotal(''), null);
  assert.equal(contentRangeTotal(null), null);
  assert.equal(contentRangeTotal(undefined), null);
});

test('contentRangeStartsAt: true only when the range begins at the asked offset', () => {
  assert.equal(contentRangeStartsAt('bytes 500-999/2000', 500), true);
  assert.equal(contentRangeStartsAt('bytes 5000-5999/9000', 500), false);
  assert.equal(contentRangeStartsAt('bytes 0-9/10', 500), false);
  assert.equal(contentRangeStartsAt('', 0), false);
  assert.equal(contentRangeStartsAt(null, 0), false);
});

test('readChunks: stops once max bytes are in, keeps the last chunk whole, cancels the reader', async () => {
  const { res, state } = body([u8(1, 2, 3), u8(4, 5, 6), u8(7, 8, 9)]);
  const chunks = await readChunks(res, 4);
  assert.deepEqual(chunks.map((c) => [...c]), [[1, 2, 3], [4, 5, 6]]);
  assert.equal(state.reads, 2);
  assert.equal(state.cancelled, true);
});

test('readChunks: a short body is read to its end', async () => {
  const { res } = body([u8(1, 2)]);
  assert.deepEqual((await readChunks(res, 100)).map((c) => [...c]), [[1, 2]]);
});

test('joinChunks: concatenates without trimming', () => {
  assert.deepEqual([...joinChunks([u8(1, 2), u8(3), u8(4, 5)])], [1, 2, 3, 4, 5]);
  assert.equal(joinChunks([]).length, 0);
});

test('readCapped: trims to max when a chunk overshoots', async () => {
  const { res, state } = body([u8(1, 2, 3), u8(4, 5, 6), u8(7, 8, 9)]);
  const out = await readCapped(res, 4);
  assert.deepEqual([...out], [1, 2, 3, 4]);
  assert.equal(state.cancelled, true);
});

test('readCapped: body shorter than max comes back whole; empty body is empty', async () => {
  assert.deepEqual([...await readCapped(body([u8(9, 8)]).res, 10)], [9, 8]);
  assert.equal((await readCapped(body([]).res, 10)).length, 0);
});
