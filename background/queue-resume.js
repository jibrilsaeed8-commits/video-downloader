/**
 * queue-resume.js — picks jobs back up after a service-worker restart, and
 * fails offscreen jobs the offscreen document lost.
 */

import { BUSY, usesOffscreen } from './job-kinds.js';
import { LOST_RECORDING } from './queue-live.js';
import { brokeOverName, saveAsDismissed } from './queue-save.js';

/** A busy offscreen job missing from the offscreen document this long after its start is lost. */
export const HLS_LOST_GRACE_MS = 15_000;

/**
 * @param {{deps: object, save: Function, allJobs: Function, finish: Function, pump: Function}} ctx
 *   the queue's shared context (see queue.js)
 * @param {{partEnded: Function, pollDirect: Function, startSave: Function}} steps
 *   from queue-live.js, queue.js and queue-save.js
 */
export function createResume(ctx, { partEnded, pollDirect, startSave }) {
  const { deps, save, allJobs, finish, pump } = ctx;

  /**
   * Fail busy offscreen jobs the offscreen document isn't running any more (it
   * crashed or was closed), so they don't hold the HLS slot forever.
   * @param {string[]} activeIds  job ids the offscreen document reports
   */
  async function reconcileHls(activeIds, now = Date.now()) {
    const active = new Set(activeIds);
    for (const job of await allJobs()) {
      if (!usesOffscreen(job) || !BUSY.has(job.state) || active.has(job.id)) continue;
      if (now - (job.startedAt || 0) < HLS_LOST_GRACE_MS) continue;
      await finish(job, 'failed', job.kind === 'live' ? LOST_RECORDING : 'Stream download stopped unexpectedly — try again');
    }
  }

  /**
   * A save whose browser download never got its id: the service worker died
   * between starting the save and hearing back. Adopt the download if the
   * browser did start it, else start it again; a blob that's gone fails it.
   * One that broke off over its name is not adopted: it may be the first try,
   * with the worker gone before the one under a plain name.
   * Without this the job (or recording part) shows "Saving…" forever.
   */
  async function resumeSave(job, item, saveAs) {
    const started = await deps.downloads.search({ url: item.blobUrl }).catch(() => []);
    const found = started.find((d) => !(d.state === 'interrupted' && brokeOverName(d.error)));
    if (!found) return startSave(job, item, saveAs);
    item.downloadId = found.id;
    await save(job);
  }

  async function resumeSaves() {
    for (const job of await allJobs()) {
      if (job.kind === 'live') {
        for (const part of (job.parts || []).filter((p) => p.state === 'saving' && p.downloadId == null && p.blobUrl)) {
          try {
            await resumeSave(job, part, false);
          } catch {
            await partEnded(job, part, false);
          }
        }
      } else if (job.state === 'saving' && job.downloadId == null && job.blobUrl) {
        try {
          await resumeSave(job, job, Boolean(job.saveAs));
        } catch (err) {
          deps.offscreen.revoke(job.blobUrl);
          if (saveAsDismissed(job.saveAs, err)) await finish(job, 'cancelled');
          else await finish(job, 'failed', (err && err.message) || 'Saving failed — try again');
        }
      }
    }
  }

  async function rehydrate() {
    await resumeSaves();
    await pollDirect();
    await pump();
  }

  return { reconcileHls, rehydrate };
}
