import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mp3Request, mp3Args, partLimits, recordingSource, jobTag } from '../offscreen/job-request.js';

test('mp3Request: only 320, 192 and 128 kbps ask for an MP3', () => {
  assert.deepEqual(mp3Request({ mp3Kbps: 192, title: 'Song' }), { kbps: 192, title: 'Song' });
  assert.deepEqual(mp3Request({ mp3Kbps: '320' }), { kbps: 320, title: '' });
  assert.deepEqual(mp3Request({ mp3Kbps: 128, title: 42 }), { kbps: 128, title: '' });
  assert.equal(mp3Request({ mp3Kbps: 256 }), null);
  assert.equal(mp3Request({ mp3Kbps: 0 }), null);
  assert.equal(mp3Request({}), null);
});

test('mp3Args: first audio track to libmp3lame, with the title when there is one', () => {
  assert.deepEqual(mp3Args({ kbps: 192, title: '' }),
    ['-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '192k']);
  assert.deepEqual(mp3Args({ kbps: 128, title: 'My Song' }),
    ['-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '128k', '-metadata', 'title=My Song']);
});

test('partLimits: nothing usable gives undefined, one limit leaves the other unbounded', () => {
  assert.equal(partLimits(undefined), undefined);
  assert.equal(partLimits(null), undefined);
  assert.equal(partLimits('5'), undefined);
  assert.equal(partLimits({}), undefined);
  assert.equal(partLimits({ seconds: 0, bytes: -1 }), undefined);
  assert.equal(partLimits({ seconds: 'x', bytes: NaN }), undefined);
  assert.deepEqual(partLimits({ seconds: 5, bytes: 1000 }), { seconds: 5, bytes: 1000 });
  assert.deepEqual(partLimits({ seconds: 5 }), { seconds: 5, bytes: Infinity });
  assert.deepEqual(partLimits({ bytes: 1000 }), { seconds: Infinity, bytes: 1000 });
});

test('recordingSource: HLS playlist URLs', () => {
  assert.deepEqual(recordingSource({ videoUrl: 'https://x/v.m3u8', audioUrl: 'https://x/a.m3u8' }),
    { dash: false, video: 'https://x/v.m3u8', audio: 'https://x/a.m3u8' });
  assert.deepEqual(recordingSource({ videoUrl: 'https://x/v.m3u8', audioUrl: '' }),
    { dash: false, video: 'https://x/v.m3u8', audio: null });
  assert.equal(recordingSource({ audioUrl: 'https://x/a.m3u8' }), null);
  assert.equal(recordingSource({}), null);
});

test('recordingSource: DASH manifest with quality keys', () => {
  assert.deepEqual(recordingSource({ dashUrl: 'https://x/m.mpd', dashVideo: '0/v1', dashAudio: '0/a1' }),
    { dash: true, url: 'https://x/m.mpd', video: '0/v1', audio: '0/a1' });
  // An audio-only quality becomes the one main track.
  assert.deepEqual(recordingSource({ dashUrl: 'https://x/m.mpd', dashAudio: '0/a1' }),
    { dash: true, url: 'https://x/m.mpd', video: '0/a1', audio: null });
  assert.equal(recordingSource({ dashUrl: 'https://x/m.mpd' }), null);
});

test('recordingSource: an MP3 recording takes one track only', () => {
  assert.deepEqual(recordingSource({ mp3Kbps: 128, videoUrl: 'https://x/v.m3u8', audioUrl: 'https://x/a.m3u8' }),
    { dash: false, video: 'https://x/v.m3u8', audio: null });
  assert.deepEqual(recordingSource({ mp3Kbps: 128, dashUrl: 'https://x/m.mpd', dashVideo: '0/v1', dashAudio: '0/a1' }),
    { dash: true, url: 'https://x/m.mpd', video: '0/v1', audio: null });
});

test('jobTag: prefix plus the first eight letters and digits of the request id', () => {
  assert.equal(jobTag('j', 'ab-cd_12.34/ef567890'), 'jabcd1234');
  assert.equal(jobTag('r', 'xy'), 'rxy');
});
