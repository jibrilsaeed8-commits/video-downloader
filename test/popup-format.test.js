import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanSize, optionLabel, formatDuration, sizeLabel, progressText } from '../popup/format.js';

test('humanSize', () => {
  assert.equal(humanSize(1536), '1.5 KB');
  assert.equal(humanSize(77.9 * 1024 * 1024), '77.9 MB');
  assert.equal(humanSize(0), '0 B');
  assert.equal(humanSize(null), '');
});

test('optionLabel', () => {
  assert.equal(optionLabel({ container: 'MP4', width: 1920, height: 1080 }), 'MP4 · 1920×1080');
  assert.equal(optionLabel({ container: 'M4A', bitrateKbps: 128, group: 'audio' }), 'M4A · 128 kbps');
  assert.equal(optionLabel({ container: 'M4A', name: 'English', group: 'audio' }), 'M4A · English');
  assert.equal(optionLabel({ container: 'MP4' }), 'MP4');
});

test('formatDuration', () => {
  assert.equal(formatDuration(1367), '22:47');
  assert.equal(formatDuration(3725), '1:02:05');
  assert.equal(formatDuration(5), '0:05');
  assert.equal(formatDuration(null), '');
});

test('sizeLabel', () => {
  assert.equal(sizeLabel({ sizeBytes: 410e6, sizeIsEstimate: true }), '≈ 391 MB');
  assert.equal(sizeLabel({ sizeBytes: 21 * 1024 * 1024, sizeIsEstimate: false }), '21 MB');
  assert.equal(sizeLabel({ sizeBytes: null }), '');
});

test('progressText per job state', () => {
  assert.equal(progressText({ state: 'queued' }), 'Waiting…');
  assert.equal(progressText({ state: 'running', kind: 'hls', progress: { done: 12, total: 40, bytes: 18 * 1024 * 1024 } }), '12/40 segments · 18 MB');
  assert.equal(progressText({ state: 'running', kind: 'direct', progress: { bytes: 5 * 1024 * 1024, total: 10 * 1024 * 1024 } }), '5 MB of 10 MB');
  assert.equal(progressText({ state: 'running', kind: 'direct', progress: { bytes: 0, total: 0 } }), 'Starting…');
  assert.equal(progressText({ state: 'muxing' }), 'Muxing…');
  assert.equal(progressText({ state: 'saving' }), 'Saving…');
});

test('relativeTime', async () => {
  const { relativeTime } = await import('../popup/format.js');
  const now = Date.UTC(2026, 11, 12, 12, 0, 0);
  assert.equal(relativeTime(now - 20_000, now), 'just now');
  assert.equal(relativeTime(now - 90_000, now), '1 min ago');
  assert.equal(relativeTime(now - 3 * 3600e3, now), '3 h ago');
  assert.equal(relativeTime(now - 30 * 3600e3, now), 'yesterday');
  assert.match(relativeTime(now - 5 * 86400e3, now), /^\d{1,2} \w{3}$/);
});
