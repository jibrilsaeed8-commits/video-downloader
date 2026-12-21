/**
 * queue-history.js — the download history in chrome.storage.local
 * (`history`, newest first, at most HISTORY_CAP entries).
 */

export const HISTORY_CAP = 200;

/** @param {{deps: object}} ctx  the queue's shared context (see queue.js) */
export function createHistory(ctx) {
  const { deps } = ctx;

  /** Add a finished job to the history list (newest first). */
  async function writeHistory(job, state, savedName, error, live) {
    const got = await deps.local.get('history');
    const history = Array.isArray(got.history) ? got.history : [];
    history.unshift({
      id: job.id,
      name: job.meta && job.meta.name || job.filename,
      filename: savedName,
      thumbnail: job.meta && job.meta.thumbnail || null,
      site: job.meta && job.meta.site || null,
      sizeBytes: job.sizeBytes || (job.progress && job.progress.bytes) || null,
      finishedAt: Date.now(),
      ok: state === 'done',
      error,
      downloadId: job.downloadId ?? null,
      request: job.request,
      live,
    });
    await deps.local.set({ history: history.slice(0, HISTORY_CAP) });
  }

  async function getHistory() {
    const got = await deps.local.get('history');
    return Array.isArray(got.history) ? got.history : [];
  }

  async function clearHistory() {
    await deps.local.remove('history');
  }

  return { writeHistory, getHistory, clearHistory };
}
