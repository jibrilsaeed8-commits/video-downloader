/**
 * sender-check.js — who may give the offscreen page orders.
 *
 * Content scripts and the popup can reach the offscreen page with
 * chrome.runtime.sendMessage too. Only the service worker, which checks its own
 * senders, may start, cancel or free anything here.
 */

/**
 * @param {chrome.runtime.MessageSender|null} sender
 * @param {string} swUrl  the service worker's URL
 * @param {string} extensionId
 */
export function isFromServiceWorker(sender, swUrl, extensionId) {
  return !!sender && !sender.tab && sender.id === extensionId && sender.url === swUrl;
}
