/**
 * capture-intake.js — how captures get into a tab's list: from the network
 * sniffer (webRequest) and from content scripts. Each new capture is
 * deduplicated, then probed (HLS playlist, DASH manifest) or checked (a file
 * link with no Content-Type) so its card can fill in.
 */

import {
  classifyMedia,
  isSegmentUrl,
  isExtractorOwned,
  reachesPrivate,
  tabDashPieces,
  isDashPieceCapture,
  dedupKey,
  resolveKind,
  mergeCapture,
} from './media-utils.js';
import { probeHls } from './hls-probe.js';
import { probeDash } from './dash-probe.js';
import { checkFile } from './file-check.js';
import { FIFO_CAP } from './tab-state.js';

/** Optional capture fields content scripts may send (card metadata). */
const CARD_FIELDS = ['videoId', 'title', 'thumbnail', 'duration', 'width', 'height',
  'bitrateKbps', 'container', 'group', 'ciphered', 'hint', 'unplayable', 'captions'];

/** A capture entry from the `entry` a content script sent with addCapture. */
export function captureFromMessage(partial) {
  const entry = {
    id: partial.id || crypto.randomUUID(),
    url: partial.url,
    kind: resolveKind(partial),
    contentType: partial.contentType ?? null,
    contentLength: partial.contentLength ?? null,
    foundAt: partial.foundAt || Date.now(),
    pageUrl: partial.pageUrl ?? null,
    pageTitle: partial.pageTitle ?? null,
    source: partial.source || 'dom',
    extractor: Boolean(partial.extractor),
  };
  if (partial.note != null) entry.note = partial.note;
  for (const k of CARD_FIELDS) if (partial[k] != null) entry[k] = partial[k];
  return entry;
}

/**
 * @param {object} o
 * @param {ReturnType<import('./tab-state.js').createTabState>} o.tabState
 * @param {{ensure: (mediaUrl: string, pageUrl: string|null) => Promise<void>}} o.referers
 * @param {(tabId: number) => void} o.onChange  a tab's cards changed
 */
export function createCaptureIntake({ tabState, referers, onChange }) {
  const { persistCaptures, findCapture, setMeta } = tabState;
  const probing = new Set();
  const fileChecks = new Set();

  function addCapture(tabId, entry) {
    if (reachesPrivate(entry)) return; // never request the local network for a public page
    const entries = tabState.ensureCaptures(tabId);
    // A piece of a DASH stream on this page (e.g. seg_12.m4v): the DASH card covers it.
    if (isDashPieceCapture(entry, tabDashPieces(entries, (u) => tabState.getProbe(u)))) return;

    // Dedup by normalised URL; a re-sent capture fills in late fields
    // (duration, thumbnail…) and may upgrade its kind.
    const key = dedupKey(entry.url);
    const idx = entries.findIndex((e) => dedupKey(e.url) === key);
    if (idx >= 0) {
      const merged = mergeCapture(entries[idx], entry);
      if (JSON.stringify(merged) === JSON.stringify(entries[idx])) return;
      entries[idx] = merged;
    } else {
      entries.push(entry);
      if (entries.length > FIFO_CAP) entries.splice(0, entries.length - FIFO_CAP);
    }
    persistCaptures(tabId);
    onChange(tabId);
    const stored = idx >= 0 ? entries[idx] : entry;
    // The Referer rule must be in place before the probe's first request.
    const refererReady = referers.ensure(entry.url, stored.pageUrl);
    if (stored.kind === 'hls') refererReady.then(() => probe(entry.url, tabId));
    else if (stored.kind === 'dash' && !stored.extractor) {
      dropDashPieces(tabId); // pieces seen before this manifest, if it was probed already
      refererReady.then(() => probe(entry.url, tabId, false, 'dash', stored.pageUrl));
    }
    else if (stored.kind === 'progressive' && !stored.extractor && !stored.contentType && !stored.notMedia) {
      refererReady.then(() => checkFileCapture(tabId, stored.url));
    }
  }

  /** Remove captures that turned out to be pieces of a probed DASH stream on the tab. */
  function dropDashPieces(tabId) {
    const entries = tabState.captures(tabId);
    if (!entries) return;
    const list = tabDashPieces(entries, (u) => tabState.getProbe(u));
    if (!list.length) return;
    let changed = false;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (isDashPieceCapture(entries[i], list)) { entries.splice(i, 1); changed = true; }
    }
    if (changed) {
      persistCaptures(tabId);
      onChange(tabId);
    }
  }

  /**
   * A file link found in the page has no Content-Type yet: ask the server for
   * one byte to learn its type (web pages / JSON get no card) and its size.
   */
  async function checkFileCapture(tabId, url) {
    const key = dedupKey(url);
    if (fileChecks.has(key)) return;
    fileChecks.add(key);
    try {
      const info = await checkFile(url);
      if (!info) return; // refused / offline: unknown, keep the card
      const e = findCapture(tabId, key);
      if (!e) return;
      if (!e.contentType) e.contentType = info.contentType;
      if (e.contentLength == null && info.contentLength) e.contentLength = info.contentLength;
      if (info.notMedia) e.notMedia = true;
      persistCaptures(tabId);
      onChange(tabId);
    } finally {
      fileChecks.delete(key);
    }
  }

  /**
   * Fetch + parse an HLS playlist or DASH manifest once; cards fill in when it
   * lands. DASH pieces may come from other hosts than the .mpd: give them the
   * page's Referer too.
   */
  async function probe(url, tabId, force = false, kind = 'hls', pageUrl = null) {
    if (probing.has(url) || (!force && tabState.hasProbe(url))) return;
    probing.add(url);
    try {
      const info = kind === 'dash' ? await probeDash(url) : await probeHls(url);
      if (kind === 'dash' && info.ok) {
        await Promise.all(info.hosts.map((h) => referers.ensure('https://' + h + '/', pageUrl)));
      }
      tabState.saveProbe(url, info);
      if (kind === 'dash' && info.ok) dropDashPieces(tabId);
    } finally {
      probing.delete(url);
    }
    onChange(tabId);
  }

  /** webRequest.onResponseStarted: a media response the page loaded. */
  function handleResponseStarted(details) {
    const { url, tabId, responseHeaders } = details;
    if (tabId < 0 || url.startsWith('data:') || url.startsWith('blob:')) return;

    let contentType = null;
    let contentLength = null;
    for (const h of responseHeaders || []) {
      const name = h.name.toLowerCase();
      if (name === 'content-type') contentType = h.value || null;
      if (name === 'content-length') {
        const n = parseInt(h.value, 10);
        if (!isNaN(n)) contentLength = n;
      }
    }
    const kind = classifyMedia(url, contentType ? contentType.split(';')[0].trim() : null);
    if (!kind || isSegmentUrl(url) || isExtractorOwned(url)) return;

    const entry = {
      id: crypto.randomUUID(), url, kind,
      contentType, contentLength,
      foundAt: Date.now(), pageUrl: null, pageTitle: null,
      source: 'network', extractor: false,
    };
    // Label with the tab's title/URL so cards and filenames are meaningful.
    chrome.tabs.get(tabId)
      .then((tab) => {
        entry.pageUrl = tab.url || null;
        entry.pageTitle = tab.title || null;
        setMeta(tabId, { favicon: tab.favIconUrl || null, pageTitle: tab.title || null });
      })
      .catch(() => { /* tab gone or prerender */ })
      .finally(() => tabState.whenReady().then(() => addCapture(tabId, entry)));
  }

  // SPA navigation: extractor entries describe the previous video; drop them.
  // The extractor re-emits for the new page.
  function handleHistoryStateUpdated(d) {
    return tabState.whenReady().then(() => {
      if (d.frameId !== 0) return;
      const entries = tabState.captures(d.tabId);
      if (!entries) return;
      const kept = entries.filter((e) => !e.extractor);
      if (kept.length === entries.length) return;
      tabState.setCaptures(d.tabId, kept);
      persistCaptures(d.tabId);
      onChange(d.tabId);
    });
  }

  return { addCapture, probe, handleResponseStarted, handleHistoryStateUpdated };
}
