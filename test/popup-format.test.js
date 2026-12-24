import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanSize, optionLabel, formatDuration, sizeLabel, progressText, progressFraction, recordingParts, optionUrl, needsConfirm, maxPopupHeight } from '../popup/format.js';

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

test('optionLabel: MP3 bitrate, fps above 30, bitrate when there is no size', async () => {
  const { optionLabel, optionShort } = await import('../popup/format.js');
  assert.equal(optionLabel({ group: 'audio', container: 'MP3', bitrateKbps: 320, mp3Kbps: 320 }), 'MP3 · 320 kbps');
  assert.equal(optionShort({ group: 'audio', container: 'MP3', bitrateKbps: 192, mp3Kbps: 192 }), 'MP3 192k');
  assert.equal(optionLabel({ group: 'av', container: 'MP4', width: 1920, height: 1080, fps: 60 }), 'MP4 · 1920×1080 · 60fps');
  assert.equal(optionLabel({ group: 'av', container: 'MP4', width: 1920, height: 1080, fps: 30 }), 'MP4 · 1920×1080');
  assert.equal(optionLabel({ group: 'av', container: 'MP4', bitrateKbps: 2400 }), 'MP4 · 2.4 Mbps');
  assert.equal(optionLabel({ group: 'av', container: 'MP4', bitrateKbps: 800 }), 'MP4 · 800 kbps');
});

test('progressText: MP3 conversion shows its percentage', async () => {
  const { progressText, progressFraction } = await import('../popup/format.js');
  const job = { state: 'muxing', kind: 'convert', option: { mp3Kbps: 192 }, progress: { ratio: 0.456 } };
  assert.equal(progressText(job), 'Converting to MP3… 46%');
  assert.equal(progressFraction(job), 0.456);
  assert.equal(progressText({ ...job, progress: {} }), 'Converting to MP3…');
  assert.equal(progressText({ state: 'muxing', kind: 'hls', option: {}, progress: {} }), 'Muxing…');
});

test('DASH jobs count pieces like HLS (not bytes of a piece count)', () => {
  const job = { state: 'running', kind: 'dash', progress: { done: 160, total: 320, bytes: 301 * 1024 * 1024 } };
  assert.equal(progressText(job), '160/320 segments · 301 MB');
  assert.equal(progressFraction(job), 0.5);
});

test('optionLabel: an MP3 made from a named (dubbed) audio track shows the bitrate, then the name', () => {
  assert.equal(optionLabel({ group: 'audio', container: 'MP3', mp3Kbps: 192, bitrateKbps: 192, name: 'es-US - dubbed-auto' }), 'MP3 · 192 kbps · es-US - dubbed-auto');
  assert.equal(optionLabel({ group: 'audio', container: 'M4A', name: 'es-US - dubbed-auto' }), 'M4A · es-US - dubbed-auto');
  assert.equal(optionLabel({ group: 'audio', container: 'MP3', mp3Kbps: 320, bitrateKbps: 320 }), 'MP3 · 320 kbps');
});

test('recording parts: time, size, then the part once a part was saved', () => {
  const job = (p, extra = {}) => ({ kind: 'live', state: 'recording', progress: p, ...extra });
  const parts = (j) => recordingParts(j, 0);
  assert.deepEqual(parts(job({ seconds: 754, bytes: 210 * 1024 * 1024, part: 1 })), { saving: false, seconds: 754, time: '12:34', meta: '210 MB' });
  assert.equal(parts(job({ seconds: 754, bytes: 210 * 1024 * 1024, part: 2 })).meta, '210 MB · part 2');
  assert.deepEqual(parts(job({ seconds: 0, bytes: 0, part: 0 })), { saving: false, seconds: 0, time: '0:00', meta: '' });
  assert.deepEqual(parts(job({ seconds: 5, bytes: 9, part: 1 }, { stopping: true })), { saving: true, seconds: 5, time: '0:05', meta: '' });
  assert.equal(progressFraction(job({ seconds: 754, bytes: 1, part: 1 })), null);
});

test('recording timer runs on between progress updates, even through a long gap', () => {
  const job = { kind: 'live', state: 'recording', progress: { seconds: 40, bytes: 0, part: 0, at: 1000 } };
  assert.equal(recordingParts(job, 1000).time, '0:40');
  assert.equal(recordingParts(job, 4400).time, '0:43');
  // One slow piece can hold the next report up for 30 s: the timer keeps going.
  assert.equal(recordingParts(job, 31000).time, '1:10');
  const stopping = recordingParts({ ...job, stopping: true }, 4400);
  assert.deepEqual([stopping.saving, stopping.time], [true, '0:40']);
});

test('a report behind the timer (a piece failed) never freezes it', () => {
  const job = { kind: 'live', state: 'recording', progress: { seconds: 45, bytes: 0, part: 0, at: 0 } };
  // The timer showed 0:50 at t=0; three seconds on it shows 0:53, not 0:50 until 0:45 + 5 s.
  assert.equal(recordingParts(job, 3000, { seconds: 50, at: 0 }).time, '0:53');
  // A report ahead of the timer (the playlist window at the start) moves it forward.
  assert.equal(recordingParts({ ...job, progress: { ...job.progress, seconds: 80, at: 3000 } }, 3000, { seconds: 50, at: 0 }).time, '1:20');
  // Saving shows what the timer reached.
  assert.equal(recordingParts({ ...job, stopping: true }, 9000, { seconds: 53, at: 3000 }).time, '0:53');
});

test('recording parts: time, details and saving apart, for the card to style', () => {
  const job = { kind: 'live', state: 'recording', progress: { seconds: 754, bytes: 210 * 1024 * 1024, part: 2, at: 0 } };
  assert.deepEqual(recordingParts(job, 0), { saving: false, seconds: 754, time: '12:34', meta: '210 MB · part 2' });
  assert.deepEqual(recordingParts({ ...job, stopping: true }, 0), { saving: true, seconds: 754, time: '12:34', meta: '' });
  // A report a little behind what the timer already showed doesn't step it back.
  assert.equal(recordingParts(job, 0, { seconds: 757, at: 0 }).time, '12:37');
});

test('optionUrl: the address to copy, for every kind of option', () => {
  const src = { urls: ['https://cdn.test/a.mpd'] };
  assert.equal(optionUrl(src, { url: 'https://cdn.test/f.mp4' }), 'https://cdn.test/f.mp4');
  assert.equal(optionUrl(src, { hlsVariantUrl: 'https://cdn.test/v.m3u8' }), 'https://cdn.test/v.m3u8');
  // DASH options have neither: the manifest is the address.
  assert.equal(optionUrl(src, { url: null, hlsVariantUrl: null, dashUrl: 'https://cdn.test/a.mpd' }), 'https://cdn.test/a.mpd');
  assert.equal(optionUrl(src, null), 'https://cdn.test/a.mpd');
  assert.equal(optionUrl({ urls: [] }, {}), null);
});

test('needsConfirm: very large stream downloads ask first, HLS and DASH alike; live never', () => {
  const big = { bitrateKbps: 8000, sizeBytes: 2 * 1024 ** 3 };
  assert.equal(needsConfirm({ kind: 'hls' }, big), true);
  assert.equal(needsConfirm({ kind: 'dash' }, big), true); // ffmpeg holds every piece in memory
  assert.equal(needsConfirm({ kind: 'dash' }, { bitrateKbps: 25000 }), true);
  assert.equal(needsConfirm({ kind: 'hls' }, { bitrateKbps: 8000, sizeBytes: 900 * 1024 ** 2 }), false);
  assert.equal(needsConfirm({ kind: 'hls', live: true }, big), false);
  assert.equal(needsConfirm({ kind: 'file' }, big), false); // saved by the browser, not in memory
});

test('maxPopupHeight: full height on a normal screen, less on a short one, never tiny', () => {
  assert.equal(maxPopupHeight(1040), 600);
  assert.equal(maxPopupHeight(720), 600);
  assert.equal(maxPopupHeight(688), 600); // 720 with a 32px desktop bar
  assert.equal(maxPopupHeight(540), 460); // 1080p at 200%: what the browser gives
  assert.equal(maxPopupHeight(320), 300);
  assert.equal(maxPopupHeight(0), 600); // the screen's size is not known
  assert.equal(maxPopupHeight(undefined), 600);
});
