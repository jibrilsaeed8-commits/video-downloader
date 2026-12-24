/**
 * queue-save.js — how a browser download that can open a Save As dialog ends
 * when it never starts.
 */

/**
 * Closing the Save As dialog is the user cancelling, not a failure. Chromium
 * reports it later, as USER_CANCELED on the download; Firefox makes
 * download() itself reject, with only this text to tell it by.
 */
export function saveAsDismissed(saveAs, err) {
  return Boolean(saveAs) && /cancell?ed by the user/i.test((err && err.message) || '');
}
