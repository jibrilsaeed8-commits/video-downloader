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

  /** `id` is the video id, or `<video id>:sub` for its subtitle job. */
  function open(id, request, extra) {
    const port = chrome.runtime.connectNative(HOST);
    ports.set(id, port);
    const settle = (job) => {
      if (ports.get(id) !== port) return;
      jobs.set(id, { ...job, ...extra });
      if (job.state !== 'running') ports.delete(id);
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
    /** With `subtitleId`, only that caption track is fetched. `signIn` hands this browser's youtube.com cookies to yt-dlp, for this download only. */
    async start({ tabId, sourceId, subtitleId, signIn }) {
      const { sources } = await getTabState(tabId);
      const source = sources.find((s) => s.id === sourceId);
      const videoId = source?.ytId;
      if (!videoId) throw new Error('This card is not a YouTube video.');
      let request = { type: 'download', videoId };
      if (subtitleId) {
        const track = source.subtitles?.find((t) => t.id === subtitleId);
        if (!track) throw new Error('That subtitle track is no longer listed.');
        request = { type: 'subtitles', videoId, lang: track.lang, auto: track.auto };
      } else request.quality = (await getSettings()).quality;
      if (signIn === true) request.cookies = await chrome.cookies.getAll({ domain: 'youtube.com' });
      const id = subtitleId ? videoId + ':sub' : videoId;
      if (ports.has(id)) return {};
      const extra = subtitleId ? { subtitleId } : {};
      jobs.set(id, { state: 'running', percent: 0, ...extra });
      open(id, request, extra);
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
