/**
 * queue-offscreen-hosts.js — remembers hosts whose direct files only
 * downloaded through the offscreen fetch.
 */

/**
 * Hosts whose files only downloaded through the offscreen fetch (session
 * storage). A browser download can't send the site's Referer (session rules
 * don't reach chrome.downloads), so their next file skips that doomed try.
 */
const OFFSCREEN_HOSTS_KEY = 'offscreenHosts';
const OFFSCREEN_HOSTS_CAP = 50;

function hostOf(url) {
  try { return new URL(url).host; } catch { return null; }
}

/** @param {{deps: object}} ctx  the queue's shared context (see queue.js) */
export function createOffscreenHosts(ctx) {
  const { deps } = ctx;

  async function offscreenHosts() {
    const got = await deps.storage.get(OFFSCREEN_HOSTS_KEY);
    return Array.isArray(got[OFFSCREEN_HOSTS_KEY]) ? got[OFFSCREEN_HOSTS_KEY] : [];
  }

  async function offscreenHost(url) {
    const host = hostOf(url);
    return Boolean(host) && (await offscreenHosts()).includes(host);
  }

  async function rememberOffscreenHost(url) {
    const host = hostOf(url);
    if (!host) return;
    const hosts = (await offscreenHosts()).filter((h) => h !== host);
    hosts.push(host);
    await deps.storage.set({ [OFFSCREEN_HOSTS_KEY]: hosts.slice(-OFFSCREEN_HOSTS_CAP) });
  }

  return { offscreenHost, rememberOffscreenHost };
}
