/**
 * tab-state.js — what the service worker knows about each tab: its captures,
 * page meta, the user's custom names and hidden cards, and the cache of
 * probed playlists and manifests.
 *
 * Everything that must survive the worker being stopped lives in
 * chrome.storage.session; start() restores it, and every handler that reads
 * or changes state waits on the promise it returns (`ready`).
 */

import { dedupKey } from './media-utils.js';
import { buildSources } from './sources.js';

export const FIFO_CAP = 200;
const PERSIST_MS = 100;
/** Longest custom name a user can give a source. */
const MAX_CUSTOM_NAME = 150;

/**
 * @param {object} o
 * @param {object} o.session  chrome.storage.session
 * @param {() => Promise<object>} o.getSettings
 * @param {(tabId: number) => void} o.onChange  a tab's cards changed
 */
export function createTabState({ session, getSettings, onChange }) {
  /** @type {Map<number, object[]>} tabId → captures */
  const captureMap = new Map();
  /** @type {Map<number, {mainVideo, favicon, pageTitle}>} */
  const pageMetaMap = new Map();
  /** @type {Map<number, Record<string, string>>} tabId → sourceId → custom name */
  const renameMap = new Map();
  /** @type {Map<number, Set<string>>} tabId → user-hidden source ids */
  const hiddenMap = new Map();
  /** Tabs where the user clicked "N hidden" (show everything). In memory only. */
  const revealTabs = new Set();
  /**
   * Probed HLS playlists and DASH manifests (stored under `hls:<url>` for both).
   * @type {Map<string, object>} playlist or manifest URL → probe result
   */
  const probeInfo = new Map();

  /** Set by start(): the maps are restored. */
  let ready = null;

  // ---------------------------------------------------------------- cards

  function getMeta(tabId) {
    return pageMetaMap.get(tabId) || { mainVideo: null, favicon: null, pageTitle: null };
  }

  async function getTabState(tabId) {
    await ready;
    const meta = getMeta(tabId);
    return buildSources(captureMap.get(tabId) || [], {
      settings: await getSettings(),
      hls: Object.fromEntries(probeInfo),
      mainVideo: meta.mainVideo,
      pageTitle: meta.pageTitle,
      favicon: meta.favicon,
      renames: renameMap.get(tabId) || {},
      hidden: hiddenMap.get(tabId) || new Set(),
      reveal: revealTabs.has(tabId),
      language: navigator.language || '',
    });
  }

  // ---------------------------------------------------------------- captures

  const persistTimers = new Map();
  function persistCaptures(tabId) {
    if (persistTimers.has(tabId)) clearTimeout(persistTimers.get(tabId));
    persistTimers.set(tabId, setTimeout(() => {
      persistTimers.delete(tabId);
      session.set({ [`captures:${tabId}`]: captureMap.get(tabId) || [] });
    }, PERSIST_MS));
  }

  /** The tab's capture whose dedupKey is `key`. */
  function findCapture(tabId, key) {
    return (captureMap.get(tabId) || []).find((x) => dedupKey(x.url) === key);
  }

  /** The tab's capture list, created empty if the tab has none yet. */
  function ensureCaptures(tabId) {
    if (!captureMap.has(tabId)) captureMap.set(tabId, []);
    return captureMap.get(tabId);
  }

  // ---------------------------------------------------------------- probes

  function saveProbe(url, info) {
    probeInfo.set(url, info);
    session.set({ [`hls:${url}`]: info });
  }

  /** Drop cached probes no tab's captures refer to (tokenized URLs pile up otherwise). */
  function pruneProbeCache() {
    const used = new Set();
    for (const entries of captureMap.values()) for (const e of entries) used.add(e.url);
    const stale = [...probeInfo.keys()].filter((url) => !used.has(url));
    for (const url of stale) probeInfo.delete(url);
    if (stale.length) session.remove(stale.map((url) => `hls:${url}`));
  }

  // ---------------------------------------------------------------- page meta

  function setMeta(tabId, patch) {
    const next = { ...getMeta(tabId), ...patch };
    if (JSON.stringify(next) === JSON.stringify(getMeta(tabId))) return;
    pageMetaMap.set(tabId, next);
    session.set({ [`meta:${tabId}`]: next });
    onChange(tabId);
  }

  // ---------------------------------------------------------------- user choices

  function rename(tabId, sourceId, rawName) {
    const r = { ...(renameMap.get(tabId) || {}) };
    const name = typeof rawName === 'string' ? rawName.trim().slice(0, MAX_CUSTOM_NAME) : '';
    if (name) r[sourceId] = name; else delete r[sourceId];
    renameMap.set(tabId, r);
    session.set({ [`renames:${tabId}`]: r });
  }

  function hideSource(tabId, sourceId) {
    const h = hiddenMap.get(tabId) || new Set();
    h.add(sourceId);
    hiddenMap.set(tabId, h);
    session.set({ [`hidden:${tabId}`]: [...h] });
  }

  /** Show everything again: junk-filtered cards and the ones the user hid. */
  function revealHidden(tabId) {
    revealTabs.add(tabId);
    hiddenMap.delete(tabId);
    session.remove(`hidden:${tabId}`);
  }

  // ---------------------------------------------------------------- forgetting

  /**
   * Forget everything about a tab's page. Never touches download jobs.
   * With keepEmptyCaptures the tab stays known, with an empty capture list (a
   * navigation); without it the tab is gone (closed).
   */
  function forgetTab(tabId, { keepEmptyCaptures }) {
    if (keepEmptyCaptures) captureMap.set(tabId, []);
    else captureMap.delete(tabId);
    pageMetaMap.delete(tabId);
    renameMap.delete(tabId);
    hiddenMap.delete(tabId);
    revealTabs.delete(tabId);
    if (persistTimers.has(tabId)) clearTimeout(persistTimers.get(tabId));
    if (keepEmptyCaptures) {
      session.set({ [`captures:${tabId}`]: [] });
    } else {
      session.remove([`captures:${tabId}`]);
    }
    session.remove([`meta:${tabId}`, `renames:${tabId}`, `hidden:${tabId}`]);
    pruneProbeCache();
  }

  // ---------------------------------------------------------------- restore

  async function restore() {
    let all = {};
    try { all = await session.get(null); } catch { return; }
    const touched = new Set();
    for (const [key, value] of Object.entries(all)) {
      const [prefix, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      if (prefix === 'hls') { if (!probeInfo.has(rest)) probeInfo.set(rest, value); continue; }
      const tabId = parseInt(rest, 10);
      if (isNaN(tabId)) continue;
      if (prefix === 'captures' && Array.isArray(value) && value.length) {
        // Merge: captures that arrived during the async read must not be lost.
        const live = captureMap.get(tabId) || [];
        const liveKeys = new Set(live.map((e) => dedupKey(e.url)));
        captureMap.set(tabId, value.filter((e) => !liveKeys.has(dedupKey(e.url))).concat(live).slice(-FIFO_CAP));
        touched.add(tabId);
      } else if (prefix === 'meta' && value && !pageMetaMap.has(tabId)) {
        pageMetaMap.set(tabId, value);
      } else if (prefix === 'renames' && value) {
        renameMap.set(tabId, value);
      } else if (prefix === 'hidden' && Array.isArray(value)) {
        hiddenMap.set(tabId, new Set(value));
      }
    }
    return touched;
  }

  /**
   * Restore the maps from storage; call once, after every listener is added.
   * Returns `ready`: resolved once the maps are restored and the restored
   * tabs were reported changed. It never rejects.
   */
  function start() {
    ready = restore()
      .catch(() => new Set())
      .then((touched) => { for (const tabId of touched || []) onChange(tabId); });
    return ready;
  }

  return {
    start,
    /** The promise start() returned. */
    whenReady: () => ready,
    getTabState,
    getMeta,
    setMeta,
    /** The tab's captures, or undefined for a tab with none recorded. */
    captures: (tabId) => captureMap.get(tabId),
    ensureCaptures,
    setCaptures: (tabId, list) => { captureMap.set(tabId, list); },
    findCapture,
    persistCaptures,
    /** Every tab with a capture list. */
    tabIds: () => captureMap.keys(),
    getProbe: (url) => probeInfo.get(url),
    hasProbe: (url) => probeInfo.has(url),
    saveProbe,
    rename,
    hideSource,
    revealHidden,
    forgetTab,
  };
}
