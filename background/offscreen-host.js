// Where the offscreen page (ffmpeg.wasm, segment fetches, blob URLs, preview
// frames) runs. Chrome and Edge: an offscreen document (chrome.offscreen).
// Firefox has no offscreen API, but its background is an event page with a
// DOM, so the same page loads there in a hidden iframe. Both talk to the
// background the same way (runtime messages), so nothing else changes.

export const OFFSCREEN_PATH = 'offscreen/offscreen.html';
const JUSTIFICATION = 'Run ffmpeg.wasm for HLS muxing';

/**
 * @param {{ offscreen?: object, document?: Document, getURL: (path: string) => string }} env
 *        offscreen: chrome.offscreen when the browser has it; document: the
 *        background page's document otherwise.
 * @returns {{ has: () => Promise<boolean>, open: () => Promise<void>, close: () => Promise<void> }}
 */
export function createOffscreenHost({ offscreen, document, getURL }) {
  if (offscreen) {
    return {
      has: () => offscreen.hasDocument(),
      async open() {
        if (await offscreen.hasDocument()) return;
        try {
          await offscreen.createDocument({ url: OFFSCREEN_PATH, reasons: ['BLOBS', 'WORKERS'], justification: JUSTIFICATION });
        } catch {
          await offscreen.createDocument({ url: OFFSCREEN_PATH, reasons: ['WORKERS'], justification: JUSTIFICATION });
        }
      },
      close: () => offscreen.closeDocument(),
    };
  }

  let frame = null;
  let loading = null;
  return {
    has: async () => !!(frame && frame.isConnected),
    open() {
      if (!document) return Promise.reject(new Error('no offscreen API and no document to host the offscreen page'));
      if (frame && frame.isConnected) return loading || Promise.resolve();
      frame = document.createElement('iframe');
      frame.hidden = true;
      const el = frame;
      loading = new Promise((resolve) => el.addEventListener('load', () => resolve()))
        .finally(() => { if (frame === el) loading = null; });
      frame.src = getURL(OFFSCREEN_PATH);
      (document.body || document.documentElement).appendChild(frame);
      return loading;
    },
    async close() {
      if (frame) frame.remove();
      frame = null;
      loading = null;
    },
  };
}
