/**
 * ytdlp.js — downloads YouTube streams the extension cannot fetch itself, by
 * asking the optional helper program (helper/) to run yt-dlp. One native
 * messaging port per video; an open port also keeps the service worker alive.
 */

const HOST = 'com.vdl.ytdlp';

export function createYtdlp({ chrome, getTabState, getSettings }) {
  /** videoId → {state: 'running'|'done'|'failed', percent?, file?, reason?, message?} */
  const jobs = new Map();
  const ports = new Map();

  function open(videoId, request) {
    const port = chrome.runtime.connectNative(HOST);
    ports.set(videoId, port);
    const settle = (job) => {
      if (ports.get(videoId) !== port) return;
      jobs.set(videoId, job);
      if (job.state !== 'running') ports.delete(videoId);
    };
    port.onMessage.addListener((m) => {
      if (m.type === 'progress') settle({ state: 'running', percent: m.percent });
      else if (m.type === 'done') settle({ state: 'done', file: m.file });
      else if (m.type === 'error') settle({ state: 'failed', reason: m.reason, message: m.message });
    });
    port.onDisconnect.addListener(() => {
      // Chrome puts the cause in lastError, Firefox in port.error.
      const why = chrome.runtime.lastError?.message || port.error?.message || '';
      settle(/not found|no such native|forbidden/i.test(why)
        ? { state: 'failed', reason: 'nohelper', message: 'The helper is not set up yet.' }
        : { state: 'failed', reason: 'other', message: why || 'The helper stopped unexpectedly.' });
    });
    port.postMessage(request);
  }

  return {
    /** `signIn` hands this browser's youtube.com cookies to yt-dlp, for this download only. */
    async start({ tabId, sourceId, signIn }) {
      const { sources } = await getTabState(tabId);
      const videoId = sources.find((s) => s.id === sourceId)?.ytId;
      if (!videoId) throw new Error('This card is not a YouTube video.');
      const { quality } = await getSettings();
      const request = { type: 'download', videoId, quality };
      if (signIn === true) request.cookies = await chrome.cookies.getAll({ domain: 'youtube.com' });
      if (ports.has(videoId)) return {};
      jobs.set(videoId, { state: 'running', percent: 0 });
      open(videoId, request);
      return {};
    },
    cancel({ videoId }) {
      const port = ports.get(videoId);
      ports.delete(videoId);
      jobs.delete(videoId);
      if (port) port.disconnect();
      return {};
    },
    status: () => Object.fromEntries(jobs),
  };
}
