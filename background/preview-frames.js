/**
 * preview-frames.js — preview frames for cards with no site thumbnail,
 * grabbed in the offscreen page one at a time and stored on the capture.
 */

import { dedupKey } from './media-utils.js';
import { frameTarget } from './sources.js';

/**
 * @param {object} o
 * @param {() => Promise<void>} o.ensureOffscreen
 * @param {() => void} o.maybeCloseOffscreen
 * @param {(tabId: number, key: string) => object|undefined} o.findCapture  capture by dedupKey
 * @param {(tabId: number) => void} o.persist   save the tab's captures
 * @param {(tabId: number) => void} o.onChange  the tab's cards changed
 */
export function createPreviewFrames({ ensureOffscreen, maybeCloseOffscreen, findCapture, persist, onChange }) {
  /** Capture URLs already tried (dedupKey); a failure isn't retried. */
  const frameTried = new Set();
  let frameChain = Promise.resolve();

  /**
   * Grab a frame for each card with no thumbnail (or, with `force`, one whose
   * thumbnail failed to load). One at a time, in the background.
   */
  function requestFrames(tabId, sources, force = false) {
    for (const s of sources) {
      if (s.frame || (s.thumbnail && !force)) continue;
      const target = frameTarget(s);
      if (!target) continue;
      const key = dedupKey(target.captureUrl);
      if (frameTried.has(key)) continue;
      frameTried.add(key);
      frameChain = frameChain.then(() => grabFrameFor(tabId, target, key)).catch(() => {});
    }
  }

  async function grabFrameFor(tabId, target, key) {
    await ensureOffscreen();
    const reply = await chrome.runtime.sendMessage({ type: 'thumb.grab', kind: target.kind, url: target.url, key: target.key });
    maybeCloseOffscreen();
    if (reply && reply.busy) { frameTried.delete(key); return; } // ffmpeg busy: next popup update retries
    if (!reply || !reply.dataUrl) return;
    const e = findCapture(tabId, key);
    if (!e) return;
    e.frame = reply.dataUrl;
    // The decoded size (or the file's index) names the quality of a file the page
    // never played; the index also gives a duration the page couldn't read.
    if (!e.height && reply.width > 0 && reply.height > 0) { e.width = reply.width; e.height = reply.height; }
    if (!(e.duration > 0) && reply.duration > 0) e.duration = reply.duration;
    persist(tabId);
    onChange(tabId);
  }

  return {
    requestFrames,
    /** Try every capture again (a page reloaded). */
    forgetTried() { frameTried.clear(); },
  };
}
