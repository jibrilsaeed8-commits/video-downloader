/**
 * preview-frames.js — preview frames for cards with no site thumbnail,
 * grabbed in the offscreen page one at a time and stored on the capture, with
 * the length and size found on the way. A file card that has a thumbnail but
 * no length or size gets just those, from the file's index.
 */

import { dedupKey } from './media-utils.js';
import { frameTarget } from './sources.js';
import { JUNK_MIN_SECONDS } from './source-view.js';

/** File types with no index movieInfo() can read. */
const NO_INDEX = new Set(['WEBM', 'MKV', 'TS']);

/** True when the capture `e` of a file card lacks facts its index may give, and it wasn't asked yet. */
function wantsFacts(source, e) {
  return source.kind === 'file' && e && !e.factsTried
    && (!(e.duration > 0) || !e.height)
    && !source.options.some((o) => NO_INDEX.has(o.container));
}

/**
 * @param {object} o
 * @param {() => Promise<void>} o.ensureOffscreen
 * @param {() => void} o.maybeCloseOffscreen
 * @param {(tabId: number, key: string) => object|undefined} o.findCapture  capture by dedupKey
 * @param {(tabId: number) => void} o.persist   save the tab's captures
 * @param {(tabId: number) => void} o.onChange  the tab's cards changed
 */
export function createPreviewFrames({ ensureOffscreen, maybeCloseOffscreen, findCapture, persist, onChange }) {
  // Both are kept per tab, as captures are: two tabs may show the same file.
  const idOf = (tabId, key) => tabId + ' ' + key;
  /** Captures already tried (idOf); a failure isn't retried. */
  const frameTried = new Set();
  /**
   * Captures whose picture waits for a download to finish with ffmpeg:
   * idOf → { tabId, key, force }. `force` is kept because the popup reports a
   * broken thumbnail only once.
   */
  const waiting = new Map();
  let listening = false;
  let frameChain = Promise.resolve();

  /**
   * Grab a frame for each card with no thumbnail (or, with `force`, one whose
   * thumbnail failed to load), and read the facts of file cards that need
   * only those. One at a time, in the background.
   */
  function requestFrames(tabId, sources, force = false) {
    for (const s of sources) {
      const target = frameTarget(s);
      if (!target) continue;
      const key = dedupKey(target.captureUrl);
      const id = idOf(tabId, key);
      const e = findCapture(tabId, key);
      if (e && e.unplayable && e.shortDuration) keepShortDuration(tabId, e);
      const forced = force || Boolean(waiting.get(id)?.force);
      if (s.frame || (s.thumbnail && !forced)) waiting.delete(id); // it has its picture by now
      const wantsFrame = !s.frame && (!s.thumbnail || forced) && !frameTried.has(id);
      const factsOnly = !wantsFrame && wantsFacts(s, e);
      if (!wantsFrame && !factsOnly) continue;
      if (wantsFrame) frameTried.add(id);
      // Kept on the capture, not in memory: one try per file even when the worker restarts.
      if (e && s.kind === 'file' && !e.factsTried) { e.factsTried = true; persist(tabId); }
      frameChain = frameChain.then(() => grabFrameFor(tabId, target, key, factsOnly, forced)).catch(() => {});
    }
  }

  async function grabFrameFor(tabId, target, key, factsOnly, force) {
    const id = idOf(tabId, key);
    await ensureOffscreen();
    const reply = await chrome.runtime.sendMessage({
      type: 'thumb.grab', kind: target.kind, url: target.url, key: target.key,
      factsOnly, skipIfBusy: waiting.has(id),
    });
    maybeCloseOffscreen();
    if (reply && reply.busy) {
      // ffmpeg busy: the next popup update retries, and so does the end of the job.
      frameTried.delete(id);
      waiting.set(id, { tabId, key, force });
      listenForJobEnd();
    } else if (!factsOnly) waiting.delete(id);
    const e = findCapture(tabId, key);
    if (reply && e) store(tabId, e, reply, factsOnly);
  }

  /**
   * Put what the reply holds on the capture. Tells the popup only when
   * something is new: its update asks for frames again, so an unchanged busy
   * reply would go round for ever.
   */
  function store(tabId, e, reply, factsOnly) {
    let changed = false;
    if (reply.dataUrl && e.frame !== reply.dataUrl) { e.frame = reply.dataUrl; changed = true; }
    // The decoded size (or the file's index) names the quality of a file the page
    // never played; the index also gives a duration the page couldn't read.
    if (!e.height && reply.width > 0 && reply.height > 0) {
      e.width = reply.width;
      e.height = reply.height;
      changed = true;
    }
    if (!(e.duration > 0) && reply.duration > 0) {
      // A short length can hide the card as junk. A page whose player simply
      // hasn't loaded the clip must not lose a card it shows, so a short length
      // read for facts alone counts only once the browser refused the file.
      if (factsOnly && !e.unplayable && reply.duration < JUNK_MIN_SECONDS) {
        e.shortDuration = reply.duration;
        persist(tabId);
      } else {
        e.duration = reply.duration;
        changed = true;
      }
    }
    if (!changed) return;
    persist(tabId);
    onChange(tabId);
  }

  /** The browser turned out to refuse a file whose short length was set aside: use it. */
  function keepShortDuration(tabId, e) {
    const seconds = e.shortDuration;
    delete e.shortDuration;
    store(tabId, e, { duration: seconds }, false);
  }

  /** Drop the waiting pictures whose capture is gone (the tab closed, or loaded another page). */
  function dropGone() {
    for (const [id, { tabId, key }] of waiting) if (!findCapture(tabId, key)) waiting.delete(id);
  }

  /**
   * Refresh the tabs with a waiting picture when an offscreen job ends; the
   * ones with an open popup then ask again. Added only once something waits:
   * a worker woken by the event has nothing waiting.
   */
  function listenForJobEnd() {
    if (listening) return;
    listening = true;
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (!message || message.type !== 'hls.finished') return false;
      if (sender.tab || sender.url !== chrome.runtime.getURL('offscreen/offscreen.html')) return false;
      dropGone();
      for (const tabId of new Set([...waiting.values()].map((w) => w.tabId))) onChange(tabId);
      return false;
    });
  }

  return {
    requestFrames,
    /** Try every capture again (a page reloaded, its captures already cleared). Other tabs' pictures keep waiting. */
    forgetTried() { frameTried.clear(); dropGone(); },
  };
}
