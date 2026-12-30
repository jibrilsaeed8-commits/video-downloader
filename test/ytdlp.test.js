import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createYtdlp } from '../background/ytdlp.js';

function setup() {
  const ports = [];
  const chrome = {
    runtime: {
      lastError: null,
      connectNative() {
        const port = {
          sent: [], closed: false,
          postMessage(m) { this.sent.push(m); },
          disconnect() { this.closed = true; },
          onMessage: { addListener: (fn) => { port.reply = fn; } },
          onDisconnect: { addListener: (fn) => { port.drop = fn; } },
        };
        ports.push(port);
        return port;
      },
    },
    cookies: { getAll: async (q) => [{ domain: '.youtube.com', asked: q.domain }] },
  };
  const getTabState = async () => ({ sources: [{ id: 's1', ytId: 'abcdefghijk' }, { id: 's2' }] });
  const ytdlp = createYtdlp({ chrome, getTabState, getSettings: async () => ({ quality: '720' }) });
  return { ytdlp, ports, chrome };
}

test('a download sends the card\'s video id and the chosen quality, and no cookies', async () => {
  const { ytdlp, ports } = setup();
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  assert.deepEqual(ports[0].sent, [{ type: 'download', videoId: 'abcdefghijk', quality: '720' }]);
});

test('youtube.com cookies are sent only when the sign-in retry asks', async () => {
  const { ytdlp, ports } = setup();
  await ytdlp.start({ tabId: 1, sourceId: 's1', signIn: true });
  assert.deepEqual(ports[0].sent[0].cookies, [{ domain: '.youtube.com', asked: 'youtube.com' }]);
});

test('a card with no video id cannot start', async () => {
  const { ytdlp, ports } = setup();
  await assert.rejects(ytdlp.start({ tabId: 1, sourceId: 's2' }), /YouTube/);
  assert.equal(ports.length, 0);
});

test('progress, finish and a second click', async () => {
  const { ytdlp, ports } = setup();
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  assert.equal(ports.length, 1);
  ports[0].reply({ type: 'progress', percent: 40 });
  assert.deepEqual(ytdlp.status(), { abcdefghijk: { state: 'running', percent: 40 } });
  ports[0].reply({ type: 'done', file: '/d/v.mp4' });
  ports[0].drop();
  assert.deepEqual(ytdlp.status(), { abcdefghijk: { state: 'done', file: '/d/v.mp4' } });
});

test('a helper that was never set up is reported as missing', async () => {
  const { ytdlp, ports, chrome } = setup();
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  chrome.runtime.lastError = { message: 'Specified native messaging host not found.' };
  ports[0].drop();
  assert.equal(ytdlp.status().abcdefghijk.reason, 'nohelper');
});

test('cancel closes the pipe and forgets the job', async () => {
  const { ytdlp, ports } = setup();
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  ytdlp.cancel({ videoId: 'abcdefghijk' });
  assert.equal(ports[0].closed, true);
  assert.deepEqual(ytdlp.status(), {});
});

test('a subtitle request is its own job and says which track', async () => {
  const sent = [];
  const chrome = {
    runtime: { connectNative: () => ({ postMessage: (m) => sent.push(m), disconnect() {},
      onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }) },
  };
  const getTabState = async () => ({ sources: [{ id: 's1', ytId: 'abcdefghijk', subtitles: [{ id: 't', lang: 'en', auto: true, format: 'yt' }] }] });
  const ytdlp = createYtdlp({ chrome, getTabState, getSettings: async () => ({ quality: '720' }) });
  await ytdlp.start({ tabId: 1, sourceId: 's1' });
  await ytdlp.start({ tabId: 1, sourceId: 's1', subtitleId: 't' });
  assert.deepEqual(sent[1], { type: 'subtitles', videoId: 'abcdefghijk', lang: 'en', auto: true });
  assert.deepEqual(Object.keys(ytdlp.status()), ['abcdefghijk', 'abcdefghijk:sub']);
  assert.equal(ytdlp.status()['abcdefghijk:sub'].subtitleId, 't');
});
