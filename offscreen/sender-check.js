/**
 * sender-check.js — who may give the offscreen page orders.
 *
 * Content scripts and the popup can reach the offscreen page with
 * chrome.runtime.sendMessage too. Only the service worker, which checks its own
 * senders, may start, cancel or free anything here.
 */

/**
 * @param {chrome.runtime.MessageSender|null} sender
 * @param {string|string[]} swUrl  the service worker's URL; or a list of the
 *        background's URLs (Firefox runs it in background/background.html)
 * @param {string} extensionId
 */
export function isFromServiceWorker(sender, swUrl, extensionId) {
  const urls = Array.isArray(swUrl) ? swUrl : [swUrl];
  return !!sender && !sender.tab && sender.id === extensionId && urls.includes(sender.url);
}
