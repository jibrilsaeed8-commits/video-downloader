/**
 * queue-live.js — live recordings: start and stop, recorder progress, and
 * saving each recorded part as its own browser download.
 */

/** `T.mp4` for a one-part recording, else `T (part N).mp4`. */
export function partFilename(filename, n, only) {
  if (only) return filename;
  const m = /^(.*?)(\.[^./\\]+)?$/.exec(filename);
  return m[1] + ' (part ' + n + ')' + (m[2] || '');
}

export const LOST_RECORDING = 'Recording stopped unexpectedly — parts already saved are kept';

/**
 * @param {{deps: object, save: Function, getJob: Function, allJobs: Function, finish: Function}} ctx
 *   the queue's shared context (see queue.js)
 * @param {{startSave: Function, saveAgain: Function}} saves  from queue-save.js
 */
export function createLive(ctx, { startSave, saveAgain }) {
  const { deps, save, getJob, allJobs, finish } = ctx;

  async function startRecording(job) {
    job.state = 'recording';
    job.startedAt = Date.now();
    job.progress = { seconds: 0, bytes: 0, part: 0 };
    job.parts = [];
    try {
      await save(job);
      await deps.offscreen.record(job);
    } catch (err) {
      await finish(job, 'failed', (err && err.message) || String(err));
    }
  }

  async function stop(jobId) {
    const job = await getJob(jobId);
    if (!job || job.kind !== 'live' || job.state !== 'recording') return;
    job.stopping = true;
    await save(job);
    await deps.offscreen.stop(job.id);
  }

  async function handleRecProgress(msg) {
    const job = await getJob(msg.requestId);
    if (!job || job.kind !== 'live' || job.state !== 'recording') return;
    job.progress = { seconds: msg.seconds || 0, bytes: msg.bytes || 0, part: msg.part || 0, at: Date.now() };
    await save(job);
  }

  async function handleRecPart(msg) {
    const job = await getJob(msg.requestId);
    if (!job || job.kind !== 'live' || !['recording', 'saving'].includes(job.state)) {
      if (msg.blobUrl) deps.offscreen.revoke(msg.blobUrl);
      return;
    }
    const filename = partFilename(job.filename, msg.part, msg.part === 1 && msg.last === true);
    const part = { n: msg.part, filename, downloadId: null, sizeBytes: msg.sizeBytes || null, state: 'saving', blobUrl: msg.blobUrl };
    job.parts.push(part);
    await save(job);
    try {
      // Never Save As: a dialog every 30 minutes while the user is away helps no one.
      await startSave(job, part, false);
    } catch {
      await partEnded(job, part, false);
    }
  }

  /** A part's browser download ended (or never started). */
  async function partEnded(job, part, ok, errorCode) {
    if (!ok && await saveAgain(job, part, false, errorCode)) return;
    if (part.blobUrl) deps.offscreen.revoke(part.blobUrl);
    part.state = ok ? 'saved' : 'failed';
    delete part.blobUrl;
    await save(job);
    await settleRecording(job);
  }

  /** A recording whose recorder ended is done once every part's download has. */
  async function settleRecording(job) {
    if (job.state !== 'saving' || job.parts.some((p) => p.state === 'saving')) return;
    const saved = job.parts.filter((p) => p.state === 'saved').length;
    if (!job.parts.length) return finish(job, 'failed', job.endError || 'Nothing was recorded');
    if (job.endError) return finish(job, 'failed', job.endError);
    if (saved < job.parts.length) return finish(job, 'failed', saved + ' of ' + job.parts.length + ' parts saved');
    return finish(job, 'done');
  }

  /** The live job and part a browser download belongs to. */
  async function findPart(downloadId) {
    for (const job of await allJobs()) {
      if (job.kind !== 'live') continue;
      const part = (job.parts || []).find((p) => p.downloadId === downloadId && p.state === 'saving');
      if (part) return { job, part };
    }
    return null;
  }

  return { startRecording, stop, handleRecProgress, handleRecPart, partEnded, settleRecording, findPart };
}
