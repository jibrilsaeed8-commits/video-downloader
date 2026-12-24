/**
 * source-view.js — pure: how finished cards are titled, judged, sorted and
 * named on disk. No chrome.* APIs here.
 */

import { sanitizeFilename } from './filename-core.js';
import { dedupKey } from './capture-store.js';

export const JUNK_MIN_SECONDS = 20;
const JUNK_MIN_BYTES = 500 * 1024;
const MAIN_MATCH_SECONDS = 2;
/** Page titles are cut here before cleaning: the patterns get slow on very long ones. */
const MAX_TITLE = 1000;

const EXT_BY_CONTAINER = {
  MP4: '.mp4', WEBM: '.webm', MOV: '.mov', MKV: '.mkv', TS: '.ts', M4A: '.m4a', VID: '.mp4',
};
const MEDIA_EXT = /\.(mp4|webm|mov|mkv|ts|m4a|m4v|mp3|aac|m3u8|mpd)$/i;

/** Strip notification counters and site suffixes from a page/video title. */
export function cleanTitle(s) {
  const t = String(s == null ? '' : s).slice(0, MAX_TITLE)
    .replace(/^\s*\(\d+\)\s*/, '')
    .replace(/\s*\bhttps?:\/\/\S+/gi, '') // links (t.co…) say nothing and eat the name length
    .replace(/\s+(-\s+YouTube|\|\s+Vimeo|on\s+Vimeo|\/\s+(X|Twitter))\s*$/i, '')
    .trim();
  // X / Twitter: 'Name on X: "post text"' → 'Name - post text'
  const post = /^(.+?) on (?:X|Twitter): ["“]([\s\S]*?)["”]?$/.exec(t);
  return post ? (post[1].trim() + ' - ' + post[2].trim()).trim() : t;
}

function sizeOf(o) {
  return o && typeof o.sizeBytes === 'number' ? o.sizeBytes : null;
}

/**
 * True when a card is the page's main video. `mainVideo.src` holds one address,
 * or for a video the browser refused every address it may load, with a space
 * between them (content.js); any of them will do. Compared the way captures
 * are, because a page may add a start time (#t=5) to the address.
 */
function matchesMain(source, mainVideo) {
  if (!mainVideo) return false;
  const srcs = mainVideo.src ? mainVideo.src.split(' ').map(dedupKey) : [];
  const isMain = (url) => Boolean(url) && srcs.includes(dedupKey(url));
  if (srcs.length && (source.options.some((o) => isMain(o.url)) || (source.urls || []).some(isMain))) return true;
  return typeof mainVideo.duration === 'number' && typeof source.duration === 'number' &&
    Math.abs(mainVideo.duration - source.duration) <= MAIN_MATCH_SECONDS;
}

/**
 * What to grab a preview frame from, for a card with no site thumbnail:
 * a file's own URL, an HLS stream's smallest video variant, or a DASH
 * manifest's smallest video quality (`key`). `captureUrl` is the capture the
 * frame is stored on. Null when there's nothing to grab.
 * @returns {{kind: 'file'|'hls'|'dash', url: string, key?: string, captureUrl: string}|null}
 */
export function frameTarget(source) {
  if (!source || source.locked || !source.urls || !source.urls.length) return null;
  const video = source.options.filter((o) => (o.group === 'av' || o.group === 'video') && !o.mp3Kbps);
  if (!video.length) return null;
  const smallest = video.reduce((a, b) => ((b.height || Infinity) < (a.height || Infinity) ? b : a));
  if (smallest.hlsVariantUrl) return { kind: 'hls', url: smallest.hlsVariantUrl, captureUrl: source.urls[0] };
  if (smallest.dashUrl && smallest.dashVideo) {
    return { kind: 'dash', url: smallest.dashUrl, key: smallest.dashVideo, captureUrl: source.urls[0] };
  }
  if (smallest.url) return { kind: 'file', url: smallest.url, captureUrl: source.urls[0] };
  return null;
}

/** True when a source looks like an ad/preview/tracking clip. */
export function isJunk(source, mainVideo) {
  if (source.kind === 'fmt' || source.locked || source.live) return false;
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
  const dist = (s) => {
    // Its length is unknown: go by address. When several cards match (a clip that
    // played, then one the browser refused), the longest is no ad.
    if (md == null) return matchesMain(s, mainVideo) ? (s.duration > 0 ? 1 / s.duration : 1) : Infinity;
    return typeof s.duration === 'number' ? Math.abs(s.duration - md) : Infinity;
  };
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
  if (option && option.container === 'MP3') ext = '.mp3';
  else if (mode === 'audio') {
    // HLS audio is remuxed to .m4a; a direct audio file keeps its container.
    const c = source.kind !== 'hls' && option && option.container;
    ext = c === 'WEBM' ? '.webm' : c === 'MKV' && source.kind === 'dash' ? '.mka' : '.m4a';
  }
  else if (source.kind === 'hls') ext = '.mp4';
  else ext = EXT_BY_CONTAINER[(option && option.container) || 'MP4'] || '.mp4';
  base = base.replace(MEDIA_EXT, '');
  return sanitizeFilename(base) + ext;
}
