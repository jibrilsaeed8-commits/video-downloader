/**
 * A stand-in `chrome` global for loading background/service_worker.js in
 * node. It records every event listener the worker adds (in order, with the
 * extra arguments such as the webRequest filter) and answers the async APIs
 * the worker calls on start with empty results.
 *
 * Every async answer arrives on a later macrotask (setTimeout), like a real
 * extension API: code that runs only after awaiting one of them cannot pass
 * for code that ran during the module's first, synchronous evaluation.
 */

const EXTENSION_ORIGIN = 'chrome-extension://stub-extension-id/';

const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 0));

function storageArea() {
  const data = {};
  return {
    data,
    get(keys) {
      if (keys == null) return later({ ...data });
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in data) out[k] = data[k];
      return later(out);
    },
    set(items) { Object.assign(data, items); return later(); },
    remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
      return later();
    },
  };
}

/**
 * Install the stub as globalThis.chrome.
 * @returns {{
 *   chrome: object,
 *   registrations: {event: string, extra: unknown[]}[],
 *   listeners: (event: string) => Function[],
 *   EXTENSION_ORIGIN: string,
 * }}
 */
export function installChromeStub() {
  const registrations = [];
  const byEvent = new Map();

  function event(name) {
    return {
      addListener(fn, ...extra) {
        registrations.push({ event: name, extra });
        if (!byEvent.has(name)) byEvent.set(name, []);
        byEvent.get(name).push(fn);
      },
      removeListener() {},
      hasListener: () => false,
    };
  }

  const chrome = {
    runtime: {
      getURL: (path) => EXTENSION_ORIGIN + path,
      getManifest: () => ({ content_scripts: [] }),
      sendMessage: () => later(undefined),
      onMessage: event('runtime.onMessage'),
      onConnect: event('runtime.onConnect'),
    },
    storage: {
      session: storageArea(),
      local: storageArea(),
      onChanged: event('storage.onChanged'),
    },
    offscreen: {
      hasDocument: () => later(false),
      createDocument: () => later(),
      closeDocument: () => later(),
    },
    declarativeNetRequest: {
      getSessionRules: () => later([]),
      updateSessionRules: () => later(),
    },
    webRequest: { onResponseStarted: event('webRequest.onResponseStarted') },
    webNavigation: {
      getAllFrames: () => later([]),
      onCommitted: event('webNavigation.onCommitted'),
      onHistoryStateUpdated: event('webNavigation.onHistoryStateUpdated'),
    },
    tabs: {
      get: (tabId) => later({ id: tabId, url: 'https://example.com/', title: 'Example', favIconUrl: null }),
      sendMessage: () => later(undefined),
      onRemoved: event('tabs.onRemoved'),
    },
    scripting: { executeScript: () => later([]) },
    action: {
      /** tabId → the last badge text set on it */
      badgeText: {},
      setBadgeText: ({ tabId, text }) => { chrome.action.badgeText[tabId] = text; return later(); },
      setBadgeBackgroundColor: () => later(),
    },
    downloads: {
      download: () => later(1),
      search: () => later([]),
      cancel: () => later(),
      show: () => {},
      showDefaultFolder: () => {},
      onChanged: event('downloads.onChanged'),
    },
    notifications: {
      create: () => later(),
      clear: () => later(),
      onClicked: event('notifications.onClicked'),
      onClosed: event('notifications.onClosed'),
    },
  };

  globalThis.chrome = chrome;
  return {
    chrome,
    registrations,
    listeners: (name) => byEvent.get(name) || [],
    EXTENSION_ORIGIN,
  };
}
