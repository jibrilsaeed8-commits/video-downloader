/**
 * ui-hub.js — keeps open popups in sync with the service worker.
 *
 * A popup connects a port named 'ui' and subscribes to its tab. It gets one
 * `snapshot`, then `sourcesChanged` (debounced per tab) and `jobChanged`
 * (every job, any tab: the Downloads strip shows jobs whose card is gone).
 */

export const DEBOUNCE_MS = 150;

/**
 * @param {object} o
 * @param {(tabId: number) => Promise<{sources: object[], hiddenCount: number}>} o.getTabState
 * @param {() => Promise<object[]>} o.listJobs
 */
export function createHub({ getTabState, listJobs }) {
  /** @type {Map<object, number>} port → tabId */
  const ports = new Map();
  /** @type {Map<number, ReturnType<typeof setTimeout>>} */
  const timers = new Map();

  function send(port, msg) {
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  }

  async function subscribe(port, tabId) {
    ports.set(port, tabId);
    port.onDisconnect.addListener(() => ports.delete(port));
    const [state, jobs] = await Promise.all([getTabState(tabId), listJobs()]);
    if (ports.has(port)) send(port, { type: 'snapshot', sources: state.sources, hiddenCount: state.hiddenCount, jobs });
  }

  function tabChanged(tabId) {
    if (timers.has(tabId)) clearTimeout(timers.get(tabId));
    timers.set(tabId, setTimeout(async () => {
      timers.delete(tabId);
      const targets = [...ports].filter(([, t]) => t === tabId).map(([p]) => p);
      if (targets.length === 0) return;
      const state = await getTabState(tabId);
      for (const p of targets) send(p, { type: 'sourcesChanged', sources: state.sources, hiddenCount: state.hiddenCount });
    }, DEBOUNCE_MS));
  }

  function jobChanged(job) {
    for (const p of [...ports.keys()]) send(p, { type: 'jobChanged', job });
  }

  function settingsChanged() {
    for (const tabId of new Set(ports.values())) tabChanged(tabId);
  }

  /** Tabs that currently have a popup open. */
  function watchedTabs() {
    return new Set(ports.values());
  }

  return { subscribe, tabChanged, jobChanged, settingsChanged, watchedTabs, portCount: () => ports.size };
}
