/**
 * offscreen-client.js — the service worker's side of the offscreen page
 * (HLS fetch + ffmpeg mux, DASH, live recording, MP3, preview frames):
 * opening it, closing it once no job needs it, noticing jobs it lost, and
 * the adapter the download queue starts and stops its jobs through.
 */

import { usesOffscreen } from './downloads.js';
import { createOffscreenHost } from './offscreen-host.js';

const OFFSCREEN_GRACE_MS = 30_000;

/**
 * @param {object} o
 * @param {() => object} o.getQueue  the download queue; read only when
 *        called, because the queue itself is built with this client's adapter.
 */
export function createOffscreenClient({ getQueue }) {
  let creatingOffscreen = null;
  let offscreenCloseTimer = null;
  // chrome.offscreen in Chrome and Edge; an iframe in Firefox's event page.
  const offscreenHost = createOffscreenHost({
    offscreen: chrome.offscreen, document: globalThis.document, getURL: (p) => chrome.runtime.getURL(p),
  });

  function ensureOffscreen() {
    if (!creatingOffscreen) {
      creatingOffscreen = (async () => {
        if (await offscreenHost.has().catch(() => false)) return;
        await offscreenHost.open();
      })().finally(() => { creatingOffscreen = null; });
    }
    return creatingOffscreen;
  }

  /** Close the offscreen doc once no offscreen job (incl. one saving its blob) remains. */
  function maybeCloseOffscreen() {
    if (offscreenCloseTimer) clearTimeout(offscreenCloseTimer);
    offscreenCloseTimer = setTimeout(async () => {
      offscreenCloseTimer = null;
      try {
        // Inside the queue's chain: no offscreen job can start between check and close.
        await getQueue().exclusive(async (jobs) => {
          if (jobs.some(usesOffscreen)) return;
          if (await offscreenHost.has()) await offscreenHost.close();
        });
      } catch { /* already gone */ }
    }, OFFSCREEN_GRACE_MS);
  }

  let missedOnce = new Set();

  /**
   * Fail busy offscreen jobs the offscreen document lost (crash, closed). A job must
   * be missing on two checks in a row: one that just ended may be missing for a
   * moment while its hls.finished message is still on the way.
   */
  async function checkOffscreenJobs() {
    let active = [];
    if (await offscreenHost.has().catch(() => false)) {
      const reply = await chrome.runtime.sendMessage({ type: 'hls.status' }).catch(() => null);
      if (!reply || !Array.isArray(reply.active)) return; // can't tell: leave jobs alone
      active = reply.active;
    }
    const missing = (await getQueue().listActive())
      .filter((j) => usesOffscreen(j) && !active.includes(j.id)).map((j) => j.id);
    const firstMiss = missing.filter((id) => !missedOnce.has(id));
    missedOnce = new Set(missing);
    await getQueue().reconcileHls([...active, ...firstMiss]);
  }

  return { ensureOffscreen, maybeCloseOffscreen, checkOffscreenJobs };
}

/**
 * The queue's `offscreen` dependency: starts, stops and cancels its jobs in
 * the offscreen page by runtime message.
 * @param {object} o
 * @param {() => Promise<void>} o.ensureOffscreen
 * @param {() => Promise<object>} o.getSettings
 */
export function createOffscreenAdapter({ ensureOffscreen, getSettings }) {
  return {
    async start(job) {
      await ensureOffscreen();
      const reply = await chrome.runtime.sendMessage({
        type: 'hls.download',
        requestId: job.id,
        mediaPlaylistUrl: job.option.hlsVariantUrl,
        audioPlaylistUrl: job.option.hlsAudioUrl || null,
        concurrency: (await getSettings()).chunks,
        mode: job.mode,
        mp3Kbps: job.option.mp3Kbps || null,
        title: (job.meta && job.meta.name) || '',
        dashUrl: job.option.dashUrl || null,
        dashVideo: job.option.dashVideo || null,
        dashAudio: job.option.dashAudio || null,
        container: job.option.container || null,
      });
      if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'offscreen did not start the job');
    },
    async fetchFile(job) {
      await ensureOffscreen();
      const reply = await chrome.runtime.sendMessage({
        type: 'file.download', requestId: job.id, url: job.option.url,
        mp3Kbps: job.option.mp3Kbps || null, title: (job.meta && job.meta.name) || '',
      });
      if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'offscreen did not start the download');
    },
    async record(job) {
      await ensureOffscreen();
      // Lowered only by the e2e tests; there is no setting for it.
      const { debugLivePartLimits } = await chrome.storage.local.get('debugLivePartLimits');
      const reply = await chrome.runtime.sendMessage({
        type: 'rec.start',
        requestId: job.id,
        videoUrl: job.option.hlsVariantUrl || null,
        audioUrl: job.option.hlsAudioUrl || null,
        dashUrl: job.option.dashUrl || null,
        dashVideo: job.option.dashVideo || null,
        dashAudio: job.option.dashAudio || null,
        container: job.option.container || null,
        audioOnly: job.option.group === 'audio',
        mp3Kbps: job.option.mp3Kbps || null,
        title: (job.meta && job.meta.name) || '',
        fromStart: Boolean((await getSettings()).liveFromStart),
        limits: debugLivePartLimits || null,
      });
      if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'offscreen did not start the recording');
    },
    async stop(jobId) {
      await chrome.runtime.sendMessage({ type: 'rec.stop', requestId: jobId }).catch(() => {});
    },
    async cancel(jobId) {
      await chrome.runtime.sendMessage({ type: 'hls.cancel', requestId: jobId }).catch(() => {});
    },
    revoke(blobUrl) {
      chrome.runtime.sendMessage({ type: 'hls.revoke', blobUrl }).catch(() => {});
    },
  };
}
