import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outputFor } from '../offscreen/job-output.js';

const out = (o) => outputFor({ tag: 'j1', audioOnly: false, mp3: null, container: null, dash: false, ...o });

test('HLS output is unchanged: MP4 / M4A with the ADTS-to-ASC filter', () => {
  assert.deepEqual(out({}), { file: 'j1_out.mp4', type: 'video/mp4', adtsToAsc: true });
  assert.deepEqual(out({ audioOnly: true }), { file: 'j1_out.m4a', type: 'audio/mp4', adtsToAsc: true });
});

test('MP3 output, from HLS or DASH, never uses the filter', () => {
  assert.deepEqual(out({ audioOnly: true, mp3: { kbps: 192 } }), { file: 'j1_out.mp3', type: 'audio/mpeg', adtsToAsc: false });
  assert.deepEqual(out({ dash: true, audioOnly: true, mp3: { kbps: 192 }, container: 'MP3' }), { file: 'j1_out.mp3', type: 'audio/mpeg', adtsToAsc: false });
});

test('DASH output follows the row container, without the filter', () => {
  assert.deepEqual(out({ dash: true, container: 'MP4' }), { file: 'j1_out.mp4', type: 'video/mp4', adtsToAsc: false });
  assert.deepEqual(out({ dash: true, container: 'WEBM' }), { file: 'j1_out.webm', type: 'video/webm', adtsToAsc: false });
  assert.deepEqual(out({ dash: true, container: 'MKV' }), { file: 'j1_out.mkv', type: 'video/x-matroska', adtsToAsc: false });
  assert.deepEqual(out({ dash: true, audioOnly: true, container: 'M4A' }), { file: 'j1_out.m4a', type: 'audio/mp4', adtsToAsc: false });
  assert.deepEqual(out({ dash: true, audioOnly: true, container: 'WEBM' }), { file: 'j1_out.webm', type: 'audio/webm', adtsToAsc: false });
});

test('DASH audio-only Matroska output is .mka', () => {
  assert.deepEqual(out({ dash: true, audioOnly: true, container: 'MKV' }), { file: 'j1_out.mka', type: 'audio/x-matroska', adtsToAsc: false });
});
