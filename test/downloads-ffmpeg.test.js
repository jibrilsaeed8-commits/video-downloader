import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, direct, hls, states } from './helpers/queue-fixture.js';

// ---- MP3 conversion of a file: fetched + converted in the offscreen document

const mp3File = (n) => ({
  sourceId: 'm' + n, tabId: 1, mode: 'audio', filename: 'm' + n + '.mp3', saveAs: false,
  option: { id: 'om' + n, url: 'https://x.test/' + n + '.mp4', container: 'MP3', mp3Kbps: 192, group: 'audio' },
  meta: { name: 'Song ' + n, thumbnail: null, site: 'x.test' },
});

test('an MP3 conversion of a file runs in the offscreen document, not chrome.downloads', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(mp3File(1));
  assert.equal(job.kind, 'convert');
  assert.deepEqual(calls.offFetch, [job.id]);
  assert.equal(calls.download.length, 0);
});

test('ffmpeg jobs run one at a time: conversions wait for a running stream', async () => {
  const { q, calls } = setup({ maxConcurrent: 3 });
  await q.enqueue(hls(1)); await q.enqueue(mp3File(2)); await q.enqueue(direct(3));
  assert.deepEqual(await states(q), { h1: 'running', m2: 'queued', s3: 'running' });
  assert.equal(calls.offFetch, undefined);
});

test('conversion progress keeps the ratio while converting', async () => {
  const { q } = setup();
  const job = await q.enqueue(mp3File(1));
  await q.handleHlsProgress({ requestId: job.id, phase: 'muxing', ratio: 0.4 });
  const [j] = await q.listActive();
  assert.equal(j.state, 'muxing');
  assert.equal(j.progress.ratio, 0.4);
});

// ---- DASH: stream download through the offscreen ffmpeg job

const dash = (n, o = {}) => ({
  sourceId: 'd' + n, tabId: 1, mode: 'av', filename: 'd' + n + '.mp4', saveAs: false,
  option: { id: 'od' + n, dashUrl: 'https://x.test/' + n + '.mpd', dashVideo: '0/0/1', dashAudio: '0/1/0', container: 'MP4', ...o },
  meta: { name: 'Dash ' + n, thumbnail: null, site: 'x.test' },
});

test('a DASH quality is a dash job started in the offscreen document', async () => {
  const { q, calls } = setup();
  const job = await q.enqueue(dash(1));
  assert.equal(job.kind, 'dash');
  assert.deepEqual(calls.offStart, [job.id]);
  assert.equal(calls.download.length, 0);
});

test('a DASH MP3 row is a dash job too', async () => {
  const { q } = setup();
  const job = await q.enqueue(dash(1, { container: 'MP3', mp3Kbps: 192, dashVideo: null }));
  assert.equal(job.kind, 'dash');
});

test('DASH and HLS jobs share ffmpeg: one at a time', async () => {
  const { q, calls } = setup({ maxConcurrent: 3 });
  await q.enqueue(dash(1)); await q.enqueue(hls(2));
  assert.deepEqual(await states(q), { d1: 'running', h2: 'queued' });
  assert.equal(calls.offStart.length, 1);
});
