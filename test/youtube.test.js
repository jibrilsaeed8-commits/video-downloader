import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// content/youtube.js is a classic content script: feed it a player response
// through the MAIN-world bridge message and collect what it reports.
function capture(streamingData) {
  const sent = [];
  let onMessage;
  const box = {
    URL,
    location: { href: 'https://www.youtube.com/watch?v=abcdefghijk', pathname: '/watch' },
    document: { title: 'Page title', querySelectorAll: () => [] },
    chrome: { runtime: { sendMessage: (m) => sent.push(m.entry), onMessage: { addListener() {} } } },
    addEventListener: (type, fn) => { if (type === 'message') onMessage = fn; },
    postMessage() {},
  };
  box.window = box;
  box.globalThis = box;
  vm.createContext(box);
  for (const file of ['extractor-util.js', 'youtube.js']) {
    vm.runInContext(fs.readFileSync(new URL(`../content/${file}`, import.meta.url), 'utf8'), box);
  }
  const playerResponse = { videoDetails: { videoId: 'abcdefghijk', title: 'Clip' }, streamingData };
  onMessage({ source: vm.runInContext('window', box), data: { source: 'vdl-yt', playerResponse } });
  return sent;
}

const video = { itag: 298, qualityLabel: '720p60', mimeType: 'video/mp4; codecs="avc1"', height: 720 };

test('a stream only YouTube\'s own player can fetch is reported as locked, not dropped', () => {
  const sent = capture({ serverAbrStreamingUrl: 'https://rr.test/videoplayback', adaptiveFormats: [video] });
  assert.deepEqual(sent.map((e) => [e.kind, e.height, e.url]),
    [['ciphered', 720, 'youtube://ciphered/abcdefghijk/298']]);
});

test('a DRM format with no address is still left out', () => {
  const sent = capture({ serverAbrStreamingUrl: 'https://rr.test/videoplayback', adaptiveFormats: [{ ...video, drmFamilies: ['WIDEVINE'] }] });
  assert.equal(sent.length, 0);
});

test('a format with a clear address stays downloadable', () => {
  const sent = capture({ serverAbrStreamingUrl: 'https://rr.test/videoplayback', formats: [{ ...video, url: 'https://rr.test/720.mp4' }] });
  assert.deepEqual(sent.map((e) => [e.kind, e.url]), [['progressive', 'https://rr.test/720.mp4']]);
});
