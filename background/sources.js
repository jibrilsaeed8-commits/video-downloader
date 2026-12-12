/**
 * sources.js — pure: turn a tab's raw captures into the cards the popup
 * shows ("sources"), each with its dropdown options.
 * No chrome.* APIs here; the service worker supplies everything via ctx.
 */

import { isNonMediaType } from './file-check.js';
import { dedupKey } from './media-utils.js';
import { sanitizeFilename, extLabel } from './filename-core.js';

const JUNK_MIN_SECONDS = 20;
const JUNK_MIN_BYTES = 500 * 1024;
const MAIN_MATCH_SECONDS = 2;

const LOCK_HINTS = {
  ciphered: 'YouTube encrypts these streams. Command-line tools such as yt-dlp can still download them.',
  'encrypted-hls': 'This stream is encrypted and this extension can\'t decrypt it.',
  live: 'Live streams aren\'t supported yet.',
};

const EXT_BY_CONTAINER = {
  MP4: '.mp4', WEBM: '.webm', MOV: '.mov', MKV: '.mkv', TS: '.ts', M4A: '.m4a', VID: '.mp4',
};
const MEDIA_EXT = /\.(mp4|webm|mov|mkv|ts|m4a|m4v|mp3|aac|m3u8|mpd)$/i;

/** FNV-1a 32-bit → 8 hex chars. Stable ids for sources/options. */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

/** Strip notification counters and site suffixes from a page/video title. */
export function cleanTitle(s) {
  const t = String(s == null ? '' : s)
    .replace(/^\s*\(\d+\)\s*/, '')
    .replace(/\s*\bhttps?:\/\/\S+/gi, '') // links (t.co…) say nothing and eat the name length
    .replace(/\s+(-\s+YouTube|\|\s+Vimeo|on\s+Vimeo|\/\s+(X|Twitter))\s*$/i, '')
    .trim();
  // X / Twitter: 'Name on X: "post text"' → 'Name - post text'
  const post = /^(.+?) on (?:X|Twitter): ["“]([\s\S]*?)["”]?$/.exec(t);
  return post ? (post[1].trim() + ' - ' + post[2].trim()).trim() : t;
}

function lockOf(reason) {
  return { reason, hint: LOCK_HINTS[reason] };
}

function sizeOf(o) {
  return o && typeof o.sizeBytes === 'number' ? o.sizeBytes : null;
}

function estimate(bitsPerSec, duration) {
  if (!bitsPerSec || !duration) return null;
  return Math.round(bitsPerSec * duration / 8);
}

/** Order options: av, video, audio; tallest first, then highest bitrate. */
function orderOptions(opts) {
  const g = { av: 0, video: 1, audio: 2 };
  return opts.sort((a, b) =>
    (g[a.group] - g[b.group]) ||
    ((b.height || 0) - (a.height || 0)) ||
    ((b.bitrateKbps || 0) - (a.bitrateKbps || 0)));
}

/**
 * Preselected option id. Prefers formats with sound (`av`); falls back to
 * silent `video`, then `audio`. Quality: largest height ≤ preferred, else
 * smallest above; 'highest' = largest.
 * @returns {string|null}
 */
export function pickDefault(options, quality) {
  if (!options || options.length === 0) return null;
  let pool = options.filter((o) => o.group === 'av');
  if (!pool.length) pool = options.filter((o) => o.group === 'video');
  if (!pool.length) {
    const audio = options.filter((o) => o.group === 'audio');
    if (!audio.length) return options[0].id;
    return audio.reduce((a, b) => ((b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a)).id;
  }
  const withH = pool.filter((o) => o.height);
  if (!withH.length) return pool[0].id;
  if (quality === 'highest') return withH.reduce((a, b) => (b.height > a.height ? b : a)).id;
  const target = parseInt(quality, 10) || 1080;
  const below = withH.filter((o) => o.height <= target);
  if (below.length) return below.reduce((a, b) => (b.height > a.height ? b : a)).id;
  return withH.reduce((a, b) => (b.height < a.height ? b : a)).id;
}

function matchesMain(source, mainVideo) {
  if (!mainVideo) return false;
  if (mainVideo.src && source.options.some((o) => o.url === mainVideo.src)) return true;
  if (mainVideo.src && source.urls && source.urls.includes(mainVideo.src)) return true;
  return typeof mainVideo.duration === 'number' && typeof source.duration === 'number' &&
    Math.abs(mainVideo.duration - source.duration) <= MAIN_MATCH_SECONDS;
}

/** True when a source looks like an ad/preview/tracking clip. */
export function isJunk(source, mainVideo) {
  if (source.kind === 'fmt' || source.locked) return false;
  if (matchesMain(source, mainVideo)) return false;
  if (source.probeFailed) return true;
  if (typeof source.duration === 'number' && source.duration < JUNK_MIN_SECONDS) return true;
  const def = source.options.find((o) => o.id === source.defaultOption) || source.options[0];
  const size = sizeOf(def);
  return size != null && size < JUNK_MIN_BYTES;
}

/** Sort cards: 'smart' | 'newest' | 'oldest'. Returns a new array. */
export function sortSources(sources, mode, mainVideo) {
  const list = sources.slice();
  if (mode === 'newest') return list.sort((a, b) => b.foundAt - a.foundAt);
  if (mode === 'oldest') return list.sort((a, b) => a.foundAt - b.foundAt);
  const md = mainVideo && typeof mainVideo.duration === 'number' ? mainVideo.duration : null;
  const dist = (s) => (md != null && typeof s.duration === 'number' ? Math.abs(s.duration - md) : Infinity);
  const size = (s) => sizeOf(s.options.find((o) => o.id === s.defaultOption)) || 0;
  return list.sort((a, b) =>
    ((b.kind === 'fmt') - (a.kind === 'fmt')) ||
    (dist(a) - dist(b)) ||
    (size(b) - size(a)) ||
    (b.foundAt - a.foundAt));
}

/** Download filename for a card + option. Rename wins; extension added once. */
export function effectiveFilename(source, option, mode) {
  const custom = source.customName && source.customName.trim();
  let base = custom || source.title || 'video';
  let ext;
  if (mode === 'audio') {
    // HLS audio is remuxed to .m4a; a direct audio file keeps its container.
    ext = source.kind !== 'hls' && option && option.container === 'WEBM' ? '.webm' : '.m4a';
  }
  else if (source.kind === 'hls') ext = '.mp4';
  else ext = EXT_BY_CONTAINER[(option && option.container) || 'MP4'] || '.mp4';
  base = base.replace(MEDIA_EXT, '');
  return sanitizeFilename(base) + ext;
}

// ---------------------------------------------------------------------------

function fmtOption(c) {
  const sizeBytes = c.contentLength || estimate(c.bitrateKbps ? c.bitrateKbps * 1000 : 0, c.duration);
  return {
    id: hash('o:' + c.url),
    group: c.group || 'av',
    container: c.container || extLabel(c),
    width: c.width || null,
    height: c.height || null,
    bitrateKbps: c.bitrateKbps || null,
    sizeBytes: sizeBytes || null,
    sizeIsEstimate: !c.contentLength && !!sizeBytes,
    url: c.url,
  };
}

function hlsOptions(info) {
  if (info.kind === 'master') {
    const opts = info.variants.map((v) => ({
      id: hash('o:' + v.url),
      group: v.hasAudio ? 'av' : 'video',
      container: 'MP4',
      width: v.width || null,
      height: v.height || null,
      bitrateKbps: v.bandwidth ? Math.round(v.bandwidth / 1000) : null,
      sizeBytes: estimate(v.bandwidth, info.duration),
      sizeIsEstimate: true,
      hlsVariantUrl: v.url,
      hlsAudioUrl: v.audioUrl || null,
    }));
    for (const a of info.audioOnly || []) {
      opts.push({
        id: hash('o:' + a.url), group: 'audio', container: 'M4A', name: a.name || null,
        width: null, height: null, bitrateKbps: null, sizeBytes: null, sizeIsEstimate: false,
        hlsVariantUrl: a.url, hlsAudioUrl: null,
      });
    }
    return opts;
  }
  return [];
}

function finish(source, settings) {
  source.options = orderOptions(source.options);
  source.defaultOption = source.locked ? null : pickDefault(source.options, settings.quality);
  const def = source.options.find((o) => o.id === source.defaultOption);
  source.noSound = !!def && def.group === 'video';
  return source;
}

/** HLS streams this close in length are taken to be the same video. */
const SAME_VIDEO_SECONDS = 1;

/**
 * Some sites publish one master playlist per quality (each with a single
 * variant). Fold probed, usable HLS cards of the same length into the first
 * one, so the video is one card with a quality list. Mutates `groups`.
 */
function mergeSameVideoHls(groups) {
  const primaries = [];
  for (const [key, s] of groups) {
    if (s.kind !== 'hls' || s.locked || s.probing || s.probeFailed || !s.options.length) continue;
    if (typeof s.duration !== 'number') continue;
    const into = primaries.find((p) => Math.abs(p.duration - s.duration) <= SAME_VIDEO_SECONDS);
    if (!into) { primaries.push(s); continue; }
    for (const o of s.options) if (!into.options.some((x) => x.id === o.id)) into.options.push(o);
    for (const u of s.urls) if (!into.urls.includes(u)) into.urls.push(u);
    if (!into.thumbnail && s.thumbnail) into.thumbnail = s.thumbnail;
    into.foundAt = Math.min(into.foundAt, s.foundAt);
    groups.delete(key);
  }
}

/**
 * @param {object[]} captures  raw MediaEntry captures for one tab
 * @param {object} ctx  { settings, hls: {url: HlsInfo}, mainVideo, renames,
 *                        hidden: Set, pageTitle, favicon, reveal }
 * @returns {{sources: object[], hiddenCount: number}}
 */
export function buildSources(captures, ctx) {
  const settings = ctx.settings;
  const hlsInfo = ctx.hls || {};
  const pageTitle = cleanTitle(ctx.pageTitle || '');
  const groups = new Map();

  const base = (key, kind, c) => {
    if (!groups.has(key)) {
      groups.set(key, {
        id: hash(key), kind, key,
        title: '', customName: null,
        thumbnail: null, duration: null,
        site: hostOf(c.pageUrl || ''), favicon: ctx.favicon || null,
        options: [], defaultOption: null, locked: null, noSound: false,
        probing: false, probeFailed: false,
        foundAt: c.foundAt || 0, urls: [], _ciphered: 0, _live: false,
      });
    }
    const s = groups.get(key);
    s.foundAt = Math.min(s.foundAt, c.foundAt || s.foundAt);
    if (!s.thumbnail && c.thumbnail) s.thumbnail = c.thumbnail;
    if (s.duration == null && typeof c.duration === 'number') s.duration = c.duration;
    if (!s.title && c.title) s.title = cleanTitle(c.title);
    if (!s.urls.includes(c.url)) s.urls.push(c.url);
    return s;
  };

  // Variant URLs of every probed master: their media playlists fold in.
  const variantUrls = new Set();
  for (const c of captures) {
    const info = c.kind === 'hls' && hlsInfo[c.url];
    if (info && info.ok && info.kind === 'master') {
      for (const v of info.variants) variantUrls.add(dedupKey(v.url));
      for (const a of info.audioOnly || []) variantUrls.add(dedupKey(a.url));
    }
  }

  for (const c of captures) {
    if (c.extractor) {
      const key = 'fmt:' + (c.source || hostOf(c.pageUrl)) + ':' + (c.videoId || c.pageUrl || '');
      const s = base(key, 'fmt', c);
      if (c.ciphered || c.kind === 'ciphered') { s._ciphered++; continue; }
      if (c.kind === 'hls') {
        const info = hlsInfo[c.url];
        if (!info || !info.ok) continue;
        if (info.live) { s._live = true; continue; }
        if (info.encrypted) continue;
        s.options.push(...hlsOptions(info).map((o) => ({ ...o, id: hash('o:fmt-hls:' + (o.hlsVariantUrl || '')) })));
        continue;
      }
      if (c.kind !== 'progressive') continue;
      const o = fmtOption(c);
      if (!s.options.some((x) => x.id === o.id)) s.options.push(o);
      continue;
    }

    if (c.kind === 'hls') {
      const k = dedupKey(c.url);
      if (variantUrls.has(k)) continue;
      const s = base('hls:' + k, 'hls', c);
      const info = hlsInfo[c.url];
      if (!info) { s.probing = true; continue; }
      if (!info.ok || info.segments === 0) { s.probeFailed = true; continue; }
      if (typeof info.duration === 'number') s.duration = info.duration;
      if (info.encrypted) { s.locked = lockOf('encrypted-hls'); continue; }
      if (info.live) { s.locked = lockOf('live'); continue; }
      if (info.kind === 'master') s.options = hlsOptions(info);
      else {
        s.options = [{
          id: hash('o:' + c.url), group: 'av', container: 'MP4', width: null, height: null,
          bitrateKbps: null, sizeBytes: null, sizeIsEstimate: false, hlsVariantUrl: c.url, hlsAudioUrl: null,
        }];
      }
      continue;
    }

    if (c.kind === 'dash') {
      base('dash:' + dedupKey(c.url), 'dash', c);
      continue;
    }

    // progressive file — unless it turned out to be a web page / JSON
    if (c.notMedia || isNonMediaType(c.contentType)) continue;
    const s = base('file:' + dedupKey(c.url), 'file', c);
    const o = fmtOption(c);
    const prev = s.options[0];
    if (!prev) s.options.push(o);
    else if (!prev.sizeBytes && o.sizeBytes) s.options[0] = { ...o, id: prev.id };
  }

  mergeSameVideoHls(groups);

  const all = [];
  let hiddenCount = 0;
  for (const s of groups.values()) {
    if (s.kind === 'fmt' && s.options.length === 0) {
      if (s._ciphered) s.locked = lockOf('ciphered');
      else if (s._live) s.locked = lockOf('live');
      else continue; // nothing usable and nothing to explain
    }
    if (!s.title) s.title = pageTitle || 'Video';
    if (ctx.renames && ctx.renames[s.id]) s.customName = ctx.renames[s.id];
    finish(s, settings);
    delete s._ciphered; delete s._live; delete s.key;

    const userHidden = ctx.hidden && ctx.hidden.has(s.id);
    const junk = settings.hideJunk && isJunk(s, ctx.mainVideo);
    if (!ctx.reveal && (userHidden || junk)) { hiddenCount++; continue; }
    all.push(s);
  }

  return { sources: sortSources(all, settings.sort, ctx.mainVideo), hiddenCount };
}
