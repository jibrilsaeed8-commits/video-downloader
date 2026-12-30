/**
 * popup-api.js — what the popup can ask the service worker: one async
 * handler per request type, each returning the reply payload. The sender
 * check and the `{ ok, ... }` reply are in messages.js.
 */

import { contentScriptFiles } from './content-scripts.js';
import { saveSettings, normalizeSettings } from './settings.js';

/**
 * @param {object} o
 * @param {ReturnType<import('./tab-state.js').createTabState>} o.tabState
 * @param {object} o.queue  the download queue
 * @param {(url: string, tabId: number, force?: boolean, kind?: string, pageUrl?: string|null) => Promise<void>} o.probe
 * @param {(tabId: number, sources: object[], force?: boolean) => void} o.requestFrames
 * @param {(request: object) => Promise<{job: object}>} o.startDownload
 * @param {(tabId: number) => void} o.clearTab
 * @param {(tabId: number) => void} o.onChange  a tab's cards changed
 * @param {ReturnType<import('./settings-cache.js').createSettingsCache>} o.settingsCache
 * @returns {Record<string, (m: object) => Promise<object>>} request type → handler
 */
export function createPopupHandlers({ tabState, queue, probe, requestFrames, startDownload, clearTab, onChange, settingsCache, ytdlp, subtitles }) {
  const { getTabState } = tabState;
  const { getSettings } = settingsCache;

  async function forceDetect(tabId) {
    const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []) || [];
    await Promise.all(frames.map(async (f) => {
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'vdl.rescan' }, { frameId: f.frameId });
      } catch {
        // No content script in this frame (opened before the extension
        // loaded, or a frame we couldn't reach): inject it, which scans.
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [f.frameId] }, files: contentScriptFiles(chrome.runtime.getManifest()),
        }).catch(() => {});
      }
    }));
    for (const c of tabState.captures(tabId) || []) {
      const info = tabState.getProbe(c.url);
      if (c.kind === 'hls' && (!info || !info.ok)) probe(c.url, tabId, true);
      else if (c.kind === 'dash' && !c.extractor && (!info || !info.ok)) probe(c.url, tabId, true, 'dash', c.pageUrl);
    }
    onChange(tabId);
  }

  /** request type → async handler returning the reply payload */
  return {
    async download(m) { return startDownload(m); },
    async saveSubtitle(m) { return subtitles.save(m); },
    async ytStart(m) { return ytdlp.start(m); },
    async ytCancel(m) { return ytdlp.cancel(m); },
    async ytStatus() { return { jobs: ytdlp.status() }; },
    async cancel(m) { await queue.cancel(m.jobId); return {}; },
    async stop(m) { await queue.stop(m.jobId); return {}; },
    async rename(m) {
      tabState.rename(m.tabId, m.sourceId, m.name);
      onChange(m.tabId);
      return {};
    },
    async hideSource(m) {
      tabState.hideSource(m.tabId, m.sourceId);
      onChange(m.tabId);
      return {};
    },
    async thumbBroken(m) {
      const { sources } = await getTabState(m.tabId);
      const s = sources.find((x) => x.id === m.sourceId);
      if (s) requestFrames(m.tabId, [s], true);
      return {};
    },
    async revealHidden(m) {
      tabState.revealHidden(m.tabId);
      onChange(m.tabId);
      return {};
    },
    async forceDetect(m) { await forceDetect(m.tabId); return {}; },
    async clearList(m) { clearTab(m.tabId); return {}; },
    async openFolder() { chrome.downloads.showDefaultFolder(); return {}; },
    async showFile(m) {
      const [item] = await chrome.downloads.search({ id: m.downloadId });
      if (!item || item.exists === false) throw new Error('The file was moved or deleted.');
      chrome.downloads.show(m.downloadId);
      return {};
    },
    async retry(m) { return { job: await queue.retry(m.historyId) }; },
    async getHistory() { return { history: await queue.getHistory() }; },
    async clearHistory() { await queue.clearHistory(); return {}; },
    async getSettings() { return { settings: await getSettings() }; },
    async saveSettings(m) {
      const s = normalizeSettings(m.settings || {});
      await saveSettings(s);
      settingsCache.set(s);
      return { settings: s };
    },
  };
}
