/**
 * referer.js — many video CDNs refuse requests without the site's Referer
 * (e.g. HTTP 412/403). The page's own requests carry it; the extension's
 * (HLS probe, segment fetches, chrome.downloads) don't, and can't set it:
 * Referer is a forbidden header for fetch().
 *
 * So for every media host we capture, a declarativeNetRequest session rule
 * sets Referer to the page's origin — the same value a browser sends for a
 * cross-origin request. The rule only matches requests the extension itself
 * starts (`initiatorDomains`: its id) outside any tab: the user's browsing,
 * and web pages' own service workers, are never touched. chrome.downloads
 * requests don't get it either way; a refused direct download falls back to
 * the offscreen fetch, which does.
 */

/** Session rules kept at most; oldest dropped first. */
export const MAX_RULES = 100;

/** "https://site/" for an http(s) page URL, else null. */
export function refererOf(pageUrl) {
  try {
    const u = new URL(pageUrl);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin + '/' : null;
  } catch {
    return null;
  }
}

function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/**
 * The host of the extension's own URLs: the id in Chrome, the per-install UUID
 * in Firefox (where runtime.id is the add-on id, which never shows up as a
 * request's initiator). Null outside an extension.
 */
export function extensionHost() {
  try {
    return new URL(chrome.runtime.getURL('')).hostname || null;
  } catch {
    return null;
  }
}

/** The DNR rule for one media host. `extensionId` is the host from extensionHost(). */
export function refererRule(id, host, referer, extensionId = extensionHost()) {
  return {
    id,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }] },
    condition: { requestDomains: [host], tabIds: [-1], ...(extensionId ? { initiatorDomains: [extensionId] } : {}) },
  };
}

/**
 * @param {{getSessionRules: Function, updateSessionRules: Function}} dnr
 *        chrome.declarativeNetRequest (or a fake)
 * @param {{isBusy?: (host: string) => Promise<boolean>|boolean}} [o]
 *        isBusy: a running download uses this host. Its rule is then kept: a
 *        rule is one per host, and switching its Referer mid-download can get
 *        the rest of the pieces refused.
 */
export function createRefererRules(dnr, o = {}) {
  let chain = Promise.resolve();

  async function apply(mediaUrl, pageUrl) {
    const host = hostOf(mediaUrl);
    const referer = refererOf(pageUrl);
    if (!host || !referer) return;
    const rules = await dnr.getSessionRules();
    const mine = rules.filter((r) => r.action && r.action.type === 'modifyHeaders' &&
      r.condition && Array.isArray(r.condition.requestDomains));
    const existing = mine.find((r) => r.condition.requestDomains[0] === host);
    if (existing && existing.action.requestHeaders[0].value === referer) return;
    if (existing && o.isBusy && await o.isBusy(host)) return;

    const removeRuleIds = existing ? [existing.id] : [];
    if (!existing && mine.length >= MAX_RULES) {
      const oldest = mine.slice().sort((a, b) => a.id - b.id).slice(0, mine.length - MAX_RULES + 1);
      removeRuleIds.push(...oldest.map((r) => r.id));
    }
    const id = existing ? existing.id : rules.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    await dnr.updateSessionRules({ removeRuleIds, addRules: [refererRule(id, host, referer)] });
  }

  return {
    /** Make sure requests the extension sends to mediaUrl's host carry pageUrl's origin as Referer. */
    ensure(mediaUrl, pageUrl) {
      const run = chain.then(() => apply(mediaUrl, pageUrl)).catch((err) => {
        console.warn('[vdl] referer rule failed:', err && err.message);
      });
      chain = run;
      return run;
    },
  };
}
