// Shared fixtures for the downloads-*.test.js files: a fake chrome.storage and a queue wired to fakes.

import { createQueue } from '../../background/downloads.js';

export function memStore() {
  const data = {};
  return {
    data,
    async get(keys) {
      if (keys == null) return structuredClone(data); // chrome.storage returns copies
      const ks = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of ks) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) data[k] = structuredClone(v); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
  };
}

export function setup(settings = {}) {
  const calls = { download: [], cancelDl: [], offStart: [], offCancel: [], revoke: [], notify: [], changes: [] };
  let nextDl = 100;
  const searchState = {};
  const deps = {
    storage: memStore(),
    local: memStore(),
    downloads: {
      async download(opts) { calls.download.push(opts); return nextDl++; },
      async search({ id }) { return searchState[id] ? [searchState[id]] : []; },
      async cancel(id) { calls.cancelDl.push(id); },
    },
    notify: (title, msg, jobId) => calls.notify.push({ title, msg, jobId }),
    offscreen: {
      async start(job) { calls.offStart.push(job.id); },
      async cancel(jobId) { calls.offCancel.push(jobId); },
      async fetchFile(job) { (calls.offFetch ||= []).push(job.id); },
      async record(job) { (calls.offRecord ||= []).push(job.id); },
      async stop(jobId) { (calls.offStop ||= []).push(jobId); },
      revoke: (u) => calls.revoke.push(u),
    },
    getSettings: async () => ({ maxConcurrent: 3, notify: true, keepHistory: true, ...settings }),
    onChange: (job) => calls.changes.push({ id: job.id, state: job.state }),
  };
  return { q: createQueue(deps), deps, calls, searchState };
}

export const direct = (n) => ({
  sourceId: 's' + n, tabId: 1, mode: 'av', filename: 'f' + n + '.mp4', saveAs: false,
  option: { id: 'o' + n, url: 'https://x.test/' + n + '.mp4' },
  meta: { name: 'Video ' + n, thumbnail: null, site: 'x.test' },
});
export const hls = (n) => ({
  sourceId: 'h' + n, tabId: 1, mode: 'av', filename: 'h' + n + '.mp4', saveAs: false,
  option: { id: 'oh' + n, hlsVariantUrl: 'https://x.test/' + n + '.m3u8', hlsAudioUrl: null },
  meta: { name: 'Stream ' + n, thumbnail: null, site: 'x.test' },
});

export const states = async (q) => Object.fromEntries((await q.listActive()).map((j) => [j.sourceId, j.state]));
