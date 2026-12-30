/**
 * source-merge.js — pure: fold cards that are one video (one master per
 * quality, re-fetched live masters) into one card. No chrome.* APIs here.
 */

/** HLS streams this close in length are taken to be the same video. */
const SAME_VIDEO_SECONDS = 1;

/**
 * Some sites publish one master playlist per quality (each with a single
 * variant). Fold probed, usable HLS cards of the same length into the first
 * one, so the video is one card with a quality list. Hint groups (streams only
 * named in page scripts) never become that card: they may only add their
 * qualities to a real one, and are then removed whether they matched or not.
 * Mutates `groups`.
 */
export function mergeSameVideoHls(groups) {
  const usable = (s) => s.kind === 'hls' && !s.locked && !s.probing && !s.probeFailed
    && s.options.length > 0 && typeof s.duration === 'number';
  const sameLength = (s) => primaries.find((p) => Math.abs(p.duration - s.duration) <= SAME_VIDEO_SECONDS);
  const fold = (into, s) => {
    for (const o of s.options) {
      const i = into.options.findIndex((x) => x.id === o.id);
      if (i < 0) into.options.push(o);
      // Same playlist: a master's row knows its height, a bare media playlist's doesn't.
      else if (!into.options[i].height && o.height) into.options[i] = o;
    }
    for (const u of s.urls) if (!into.urls.includes(u)) into.urls.push(u);
    if (!into.thumbnail && s.thumbnail) into.thumbnail = s.thumbnail;
    into.foundAt = Math.min(into.foundAt, s.foundAt);
    for (const t of s.subtitles || []) {
      if (!into.subtitles?.some((x) => x.url === t.url)) (into.subtitles ||= []).push(t);
    }
  };
  const primaries = [];
  for (const [key, s] of groups) {
    if (s._hint || !usable(s)) continue;
    const into = sameLength(s);
    if (!into) { primaries.push(s); continue; }
    fold(into, s);
    groups.delete(key);
  }
  for (const [key, s] of groups) {
    if (!s._hint) continue;
    const into = usable(s) && sameLength(s);
    if (into) fold(into, s);
    groups.delete(key);
  }
}

/** host + path of a URL, query left out. */
function pathOf(url) {
  try { const u = new URL(url); return u.host + u.pathname; } catch { return url; }
}

/**
 * Live streams (Twitch) re-fetch their master playlist with a new query, and
 * every fetch hands out freshly signed quality URLs, so neither the masters nor
 * the playlists the player loads match each other. Masters at the same address
 * (query left out) become one card: the first one's, so a rename or recording
 * stays on it, with the newest one's qualities, since older signed URLs expire.
 * A bare live playlist is dropped when a live master card is in the tab: it is
 * one of that master's qualities. Mutates `groups`.
 */
export function mergeLiveHls(groups) {
  const usable = (s) => s.live && !s._hint && !s.locked && !s.probing && !s.probeFailed && s.options.length > 0;
  const byPath = new Map(); // address -> [[key, card], ...]
  let anyMaster = false;
  for (const [key, s] of groups) {
    if (!usable(s)) continue;
    if (s.kind === 'fmt') { anyMaster = true; continue; } // a site's own live card (YouTube)
    if (s.kind !== 'hls' || !s._master) continue;
    anyMaster = true;
    const path = pathOf(s.urls[0]);
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push([key, s]);
  }
  for (const list of byPath.values()) {
    if (list.length < 2) continue;
    const first = list.reduce((a, b) => (b[1].foundAt < a[1].foundAt ? b : a))[1];
    const newest = list.reduce((a, b) => (b[1]._lastAt > a[1]._lastAt ? b : a))[1];
    first.options = newest.options;
    for (const [key, s] of list) {
      if (s === first) continue;
      for (const u of s.urls) if (!first.urls.includes(u)) first.urls.push(u);
      if (!first.thumbnail && s.thumbnail) first.thumbnail = s.thumbnail;
      groups.delete(key);
    }
  }
  if (!anyMaster) return;
  for (const [key, s] of groups) if (s.kind === 'hls' && !s._master && usable(s)) groups.delete(key);
}
