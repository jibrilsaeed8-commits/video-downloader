/**
 * capture-classify.js — pure: what kind of media a URL is, and which captures
 * are noise (segments, extractor-owned chunks, UI sounds). No chrome.* APIs here.
 */

import { isNonMediaType } from './file-check.js';

const PROGRESSIVE_CT = /^(video\/mp4|video\/webm|video\/quicktime|video\/x-matroska)/i;
const HLS_CT = /^(application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)/i;
const DASH_CT = /^application\/dash\+xml/i;

const PROGRESSIVE_EXT = /\.(mp4|webm|mov|mkv|m4v)(\?|#|$)/i;
const HLS_EXT = /\.m3u8(\?|#|$)/i;
const DASH_EXT = /\.mpd(\?|#|$)/i;
const SEGMENT_EXT = /\.(ts|m4s|aac|cmfa|cmfv)$/i;
/** Audio files: the network sniffer never captures them; page-scan reports of them are UI sounds. */
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|flac|m4a|weba|mid|midi)$/i;

function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Classify a URL + content-type into a media kind.
 * Playlists are checked before progressive so an `.m3u8` served with a
 * generic type is never treated as a direct file.
 * @param {string} url
 * @param {string|null} contentType  base type, no params
 * @returns {'progressive'|'hls'|'dash'|null}
 */
export function classifyMedia(url, contentType) {
  const pathname = pathOf(url);
  const ct = contentType || '';

  if (HLS_CT.test(ct) || HLS_EXT.test(pathname)) return 'hls';
  if (DASH_CT.test(ct) || DASH_EXT.test(pathname)) return 'dash';
  // A ".mp4" address that answers with a web page or JSON is not a video.
  if (PROGRESSIVE_CT.test(ct) || (PROGRESSIVE_EXT.test(pathname) && !isNonMediaType(ct))) return 'progressive';
  return null;
}

/** True for HLS/DASH segment chunks, which are noise in the capture list. */
export function isSegmentUrl(url) {
  return SEGMENT_EXT.test(pathOf(url));
}

/**
 * True for URLs that a site extractor already covers better than the sniffer
 * (YouTube's googlevideo chunk requests).
 */
export function isExtractorOwned(url) {
  try {
    const u = new URL(url);
    return /(^|\.)googlevideo\.com$/i.test(u.hostname) && u.pathname === '/videoplayback';
  } catch {
    return false;
  }
}

/**
 * True for a page-scan or page-hook capture that gets no card: a URL a site
 * extractor owns (e.g. YouTube ad / hover-preview clips played through a plain
 * <video>), or an audio file (e.g. YouTube's voice-search sounds played
 * through <audio>). Extractor captures are never ignored.
 * @param {{url: string, extractor?: boolean}} entry
 * @returns {boolean}
 */
export function ignoredCapture(entry) {
  return !entry.extractor && (isExtractorOwned(entry.url) || AUDIO_EXT.test(pathOf(entry.url)));
}
