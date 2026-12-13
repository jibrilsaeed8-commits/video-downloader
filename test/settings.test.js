import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../background/settings.js';

test('empty input gives defaults', () => {
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
  assert.deepEqual(DEFAULT_SETTINGS, {
    folder: '', saveAs: false, notify: true, maxConcurrent: 3, chunks: 4,
    quality: '1080', audioQuality: '192', sort: 'smart', hideJunk: true, keepHistory: true, showFinished: true,
    liveFromStart: false,
  });
});

test('legacy keys migrate; concurrency maps to chunks', () => {
  const s = normalizeSettings({ folder: 'Vids', concurrency: 6, saveAs: true });
  assert.equal(s.folder, 'Vids');
  assert.equal(s.chunks, 6);
  assert.equal(s.saveAs, true);
});

test('nested settings win over legacy keys', () => {
  const s = normalizeSettings({ folder: 'Old', concurrency: 2, settings: { folder: 'New', chunks: 8 } });
  assert.equal(s.folder, 'New');
  assert.equal(s.chunks, 8);
});

test('numbers are clamped', () => {
  assert.equal(normalizeSettings({ maxConcurrent: 0 }).maxConcurrent, 1);
  assert.equal(normalizeSettings({ maxConcurrent: 9 }).maxConcurrent, 6);
  assert.equal(normalizeSettings({ chunks: 0 }).chunks, 1);
  assert.equal(normalizeSettings({ chunks: 40 }).chunks, 16);
  assert.equal(normalizeSettings({ chunks: 'x' }).chunks, 4);
});

test('enums fall back to defaults', () => {
  assert.equal(normalizeSettings({ quality: '4k' }).quality, '1080');
  for (const q of ['highest', '1080', '720', '480']) assert.equal(normalizeSettings({ quality: q }).quality, q);
  assert.equal(normalizeSettings({ sort: 'x' }).sort, 'smart');
  for (const o of ['smart', 'newest', 'oldest']) assert.equal(normalizeSettings({ sort: o }).sort, o);
});

test('booleans and folder are type-checked', () => {
  const s = normalizeSettings({ notify: 'yes', folder: 42, hideJunk: false });
  assert.equal(s.notify, true);
  assert.equal(s.folder, '');
  assert.equal(s.hideJunk, false);
});

test('audioQuality: MP3 bitrate, default 192, numbers from the select accepted', async () => {
  const { normalizeSettings, DEFAULT_SETTINGS } = await import('../background/settings.js');
  assert.equal(DEFAULT_SETTINGS.audioQuality, '192');
  assert.equal(normalizeSettings({ settings: { audioQuality: 320 } }).audioQuality, '320');
  assert.equal(normalizeSettings({ settings: { audioQuality: '128' } }).audioQuality, '128');
  assert.equal(normalizeSettings({ settings: { audioQuality: '999' } }).audioQuality, '192');
});

test('liveFromStart is a boolean, off by default', () => {
  assert.equal(normalizeSettings({ liveFromStart: true }).liveFromStart, true);
  assert.equal(normalizeSettings({ liveFromStart: 'yes' }).liveFromStart, false);
});
