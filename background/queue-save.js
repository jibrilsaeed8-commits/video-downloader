/**
 * queue-save.js — hands a finished blob to the browser to save, and tries once
 * more under a plain name when the browser refuses the real one: hours of
 * recording or converting must never be lost over a file name.
 *
 * A "save" here is what holds the blob: a job, or one part of a recording.
 * Both have { filename, blobUrl, downloadId }.
 */

/** Browser-download errors a bad or too long name can cause (Firefox only says FILE_FAILED). */
const NAME_ERRORS = new Set(['FILE_FAILED', 'FILE_NAME_TOO_LONG']);

export const brokeOverName = (errorCode) => NAME_ERRORS.has(errorCode);

/**
 * Closing the Save As dialog is the user cancelling, not a failure. Chromium
 * reports it later, as USER_CANCELED on the download; Firefox makes
 * download() itself reject, with only this text to tell it by.
 */
export function saveAsDismissed(saveAs, err) {
  return Boolean(saveAs) && /cancell?ed by the user/i.test((err && err.message) || '');
}

/** @param {{deps: object, save: Function}} ctx  the queue's shared context (see queue.js) */
export function createSaves(ctx) {
  const { deps, save } = ctx;

  const download = (item, saveAs) => deps.downloads.download({ url: item.blobUrl, filename: item.filename, saveAs });

  /** Give the save its plain name. No subfolder either: that may be what was refused. */
  async function usePlainName(job, item) {
    const ext = (/\.[a-z0-9]{1,5}$/i.exec(item.filename) || [''])[0];
    item.filename = (item === job ? 'download' : 'recording (part ' + item.n + ')') + ext;
    item.plainName = true; // kept with the job, so a worker restart doesn't allow a third try
    item.downloadId = null;
    await save(job);
  }

  /**
   * Start saving a blob. Throws when the browser refuses the plain name too,
   * or when the user closed the Save As dialog.
   */
  async function startSave(job, item, saveAs) {
    try {
      item.downloadId = await download(item, saveAs);
    } catch (err) {
      if (item.plainName || saveAsDismissed(saveAs, err)) throw err;
      await usePlainName(job, item);
      item.downloadId = await download(item, saveAs);
    }
    await save(job); // outside the try: failing here must not save the file twice
  }

  /**
   * The browser took the name, then broke off. True when that was over the
   * name and the blob is being saved again; the caller must then keep it. A
   * name picked in a Save As dialog is the user's own, so it isn't replaced.
   */
  async function saveAgain(job, item, saveAs, errorCode) {
    if (!item.blobUrl || item.plainName || saveAs || !brokeOverName(errorCode)) return false;
    await usePlainName(job, item);
    try {
      item.downloadId = await download(item, saveAs);
      await save(job);
      return true;
    } catch {
      return false;
    }
  }

  return { startSave, saveAgain };
}
