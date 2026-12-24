/**
 * filename-core.js — pure filename helpers (ES module), shared by the
 * service worker and the popup.
 */

/** Longest file name produced, in characters (code points): what stays readable in a file list. */
var MAX_NAME = 100;

/**
 * Longest file name produced, in UTF-8 bytes. Linux file systems allow 255
 * bytes, not characters, and one Japanese letter takes three. The rest is
 * room for what gets added later: " (part 99)" on a recording, the browser's
 * own " (99)" on a name already taken, and Chromium's ".crdownload" while the
 * file is being written (Firefox's ".part" is shorter).
 */
var MAX_NAME_BYTES = 200;

var utf8 = new TextEncoder();

/** Windows reserved device names (case-insensitive, with or without extension). */
var RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * The start of `s` that fits both limits, cut between whole letters: never
 * inside an emoji, a flag or a letter with its accents and vowel signs. Only a
 * single letter bigger than the whole limit is cut inside.
 */
function fitStart(s, maxChars, maxBytes) {
  var take = function (pieces) {
    var out = '';
    var chars = 0;
    var bytes = 0;
    for (var piece of pieces) {
      chars += Array.from(piece).length;
      bytes += utf8.encode(piece).length;
      if (chars > maxChars || bytes > maxBytes) break;
      out += piece;
    }
    return out;
  };
  var letters = function* () {
    for (var part of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)) yield part.segment;
  };
  return take(letters()) || take(s);
}

/**
 * Leave only characters both browsers accept in a name: they refuse the whole
 * download over one control or format character, such as the joiner inside a
 * family emoji, the half-space in Persian or a right-to-left mark. Whitespace
 * goes first, or a line break would vanish and join two words. What this
 * removes may have been hiding a dot, a space or a reserved name, so every
 * other check has to run after it.
 */
function visibleText(s) {
  return String(s == null ? '' : s)
    .replace(/\p{White_Space}+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[\p{Noncharacter_Code_Point}\p{Cs}]/gu, '_')
    .replace(/ +/g, ' ')
    .trim();
}

/**
 * Make one path component safe on Windows, macOS and Linux:
 * no invisible characters, forbidden chars → '_', no '..', no trailing dots/spaces, no reserved
 * device names, max MAX_NAME characters and MAX_NAME_BYTES bytes, never
 * empty. When it has to shorten a name, it shortens the part before the extension: callers run names
 * through here more than once, and the extension must survive every pass.
 * @param {string} s
 * @returns {string}
 */
export function sanitizeFilename(s) {
  var clean = visibleText(s)
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '_');
  var ext = (clean.match(/\.[a-z0-9]{1,5}$/i) || [''])[0];
  var stem = clean.slice(0, clean.length - ext.length);
  var kept = fitStart(stem, MAX_NAME - ext.length, MAX_NAME_BYTES - ext.length);
  var out = (kept.length < stem.length ? kept.replace(/[. ]+$/, '') + ext : clean)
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
  return visibleText(folder)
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
