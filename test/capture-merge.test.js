import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCapture } from '../background/media-utils.js';

test('fills null fields from incoming', () => {
  const m = mergeCapture(
    { url: 'u', kind: 'progressive', duration: null, thumbnail: null, width: null, contentLength: null },
    { url: 'u', kind: 'progressive', duration: 42, thumbnail: 'https://t/x.jpg', width: 1280, contentLength: 99 },
  );
  assert.equal(m.duration, 42);
  assert.equal(m.thumbnail, 'https://t/x.jpg');
  assert.equal(m.width, 1280);
  assert.equal(m.contentLength, 99);
});

test('keeps existing non-null fields', () => {
  const m = mergeCapture(
    { url: 'u', kind: 'progressive', duration: 10, title: 'Old', thumbnail: 'a' },
    { url: 'u', kind: 'progressive', duration: 99, title: 'New', thumbnail: 'b' },
  );
  assert.equal(m.duration, 10);
  assert.equal(m.title, 'Old');
  assert.equal(m.thumbnail, 'a');
});

test('kind upgrades follow upgradedKind', () => {
  assert.equal(mergeCapture({ url: 'u', kind: 'progressive' }, { url: 'u', kind: 'hls' }).kind, 'hls');
  assert.equal(mergeCapture({ url: 'u', kind: 'hls' }, { url: 'u', kind: 'progressive' }).kind, 'hls');
});

test('returns a new object; inputs untouched', () => {
  const a = { url: 'u', kind: 'progressive', duration: null };
  const m = mergeCapture(a, { url: 'u', kind: 'progressive', duration: 5 });
  assert.notEqual(m, a);
  assert.equal(a.duration, null);
});
