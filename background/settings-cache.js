/**
 * settings-cache.js — the service worker's in-memory copy of the settings.
 * Read once from storage, dropped when storage says they changed, replaced
 * directly when the popup saves them.
 */

import { loadSettings } from './settings.js';

export function createSettingsCache() {
  let settingsCache = null;

  async function getSettings() {
    if (!settingsCache) settingsCache = await loadSettings();
    return settingsCache;
  }

  return {
    getSettings,
    /** Settings changed in storage: the next read loads them again. */
    invalidate() { settingsCache = null; },
    /** The popup saved these (already normalized) settings. */
    set(s) { settingsCache = s; },
  };
}
