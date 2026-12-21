/**
 * badge.js — the toolbar badge of each tab: how many cards it has, amber
 * when every card is locked by the site. Refreshed shortly after a tab's
 * cards change (several changes in a row refresh it once).
 */

const BADGE_COLOR = '#2563eb';
const BADGE_COLOR_AMBER = '#d97706';
const BADGE_MS = 150;

/**
 * @param {object} o
 * @param {(tabId: number) => Promise<{sources: object[]}>} o.getTabState
 */
export function createBadge({ getTabState }) {
  const badgeTimers = new Map();

  function refresh(tabId) {
    if (badgeTimers.has(tabId)) clearTimeout(badgeTimers.get(tabId));
    badgeTimers.set(tabId, setTimeout(async () => {
      badgeTimers.delete(tabId);
      try {
        const { sources } = await getTabState(tabId);
        const allLocked = sources.length > 0 && sources.every((s) => s.locked);
        await chrome.action.setBadgeText({ tabId, text: sources.length ? String(sources.length) : '' });
        await chrome.action.setBadgeBackgroundColor({ tabId, color: allLocked ? BADGE_COLOR_AMBER : BADGE_COLOR });
      } catch { /* tab gone */ }
    }, BADGE_MS));
  }

  return { refresh };
}
