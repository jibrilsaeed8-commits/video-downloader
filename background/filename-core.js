/**
 * filename-core.js — pure filename helpers (ES module), shared by the
 * service worker and the popup.
 */

/** Longest file name produced (well under every OS limit, leaves room for " (2)"). */
var MAX_NAME = 100;

/** Windows reserved device names (case-insensitive, with or without extension). */
var RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Make one path component safe on Windows, macOS and Linux:
 * forbidden chars → '_', no '..', no trailing dots/spaces, no reserved
 * device names, max MAX_NAME chars, never empty. When it has to shorten
 * a name, it shortens the part before the extension: callers run names
 * through here more than once, and the extension must survive every pass.
 * @param {string} s
 * @returns {string}
 */
export function sanitizeFilename(s) {
  var clean = String(s == null ? '' : s)
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  var ext = (clean.match(/\.[a-z0-9]{1,5}$/i) || [''])[0];
  var stem = Array.from(clean.slice(0, clean.length - ext.length)); // code points: never split an emoji
  var room = MAX_NAME - ext.length;
  var out = (stem.length > room ? stem.slice(0, room).join('').replace(/[. ]+$/, '') + ext : clean)
    .replace(/[. ]+$/, '');
  if (!out) out = 'video';
  if (RESERVED_NAMES.test(out)) out = '_' + out;
  return out;
}

/**
 * Sanitise a user-entered subfolder ("Videos\\Clips", "a/../b") into a
 * relative path chrome.downloads accepts. Empty string when nothing is left.
 * @param {string} folder
 * @returns {string}
 */
export function sanitizeFolder(folder) {
  return String(folder == null ? '' : folder)
    .split(/[\/\\]+/)
    .map(function (p) { return p.trim(); })
    .filter(function (p) { return p && p !== '.' && p !== '..'; })
    .map(sanitizeFilename)
    .join('/');
}

/** folder (already sanitised or not) + filename → download path */
export function joinDownloadPath(folder, filename) {
  var f = sanitizeFolder(folder);
  var name = sanitizeFilename(filename);
  return f ? f + '/' + name : name;
}

/**
 * Derive a short extension label from kind + url + contentType.
 * @param {object} entry  MediaEntry
 * @returns {string}
 */
export function extLabel(entry) {
  if (entry.kind === 'hls') return 'HLS';
  if (entry.kind === 'dash') return 'DASH';
  if (entry.kind === 'ciphered') return '✕';

  // progressive — inspect URL then content-type
  var url = entry.url || '';
  var ct = (entry.contentType || '').toLowerCase();

  if (/\.webm(\?|#|$)/i.test(url) || ct.indexOf('webm') !== -1) return 'WEBM';
  if (/\.(mov|quicktime)(\?|#|$)/i.test(url) || ct.indexOf('quicktime') !== -1) return 'MOV';
  if (/\.mkv(\?|#|$)/i.test(url) || ct.indexOf('matroska') !== -1) return 'MKV';
  if (/\.mp4(\?|#|$)/i.test(url) || ct.indexOf('mp4') !== -1) return 'MP4';
  if (/\.ts(\?|#|$)/i.test(url) || ct.indexOf('mpeg2') !== -1) return 'TS';
  return 'VID';
}

/**
 * URL basenames that say nothing about the video: playlist/manifest names,
 * player endpoints, and long hash/ID-only names.
 */
export function isGenericName(name) {
  var stem = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  if (/^(master|index|playlist|manifest|chunklist|prog_index|videoplayback|video|media|stream|output|source|file|play|download)([_-]?[a-z0-9]{0,12})?$/i.test(stem)) {
    return true;
  }
  if (/^[a-f0-9-]{16,}$/i.test(stem)) return true;   // hex / uuid
  if (/^[A-Za-z0-9]{24,}$/.test(stem) && /\d/.test(stem) && /[A-Za-z]/.test(stem)) return true; // opaque ID
  return false;
}

/**
 * Infer a download filename from a MediaEntry.
 * Site-extractor titles win; then a meaningful URL basename; then the page
 * title; then video-<id>.
 * @param {object} entry  MediaEntry
 * @returns {string}
 */
export function inferFilename(entry) {
  var label = extLabel(entry);
  var extMap = { 'MP4': '.mp4', 'WEBM': '.webm', 'MOV': '.mov', 'MKV': '.mkv',
                 'TS': '.ts', 'HLS': '.m3u8', 'DASH': '.mpd', 'VID': '.mp4' };
  var ext = extMap[label] || '.mp4';
  var title = (entry.pageTitle || '').trim();

  if (entry.extractor && title) {
    return sanitizeFilename(title.slice(0, 90)) + ext;
  }

  var name = '';
  try {
    var seg = new URL(entry.url).pathname.split('/').pop();
    if (seg) name = decodeURIComponent(seg);
  } catch (e) {
    // non-parseable URL / bad escape
  }

  if (name && !isGenericName(name)) {
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += ext;
    return sanitizeFilename(name);
  }

  if (title) {
    return sanitizeFilename(title.slice(0, 90)) + ext;
  }

  if (name) {
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += ext;
    return sanitizeFilename(name);
  }

  var shortId = (entry.id || 'x').slice(0, 8);
  return 'video-' + shortId + ext;
}
