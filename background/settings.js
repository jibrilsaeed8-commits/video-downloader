/**
 * settings.js — the extension's settings object (chrome.storage.local key
 * `settings`). Shared by the service worker and the popup.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  folder: '',
  saveAs: false,
  notify: true,
  maxConcurrent: 3,
  chunks: 4,
  quality: '1080',
  /** MP3 bitrate (kbps) for "Download as MP3". */
  audioQuality: '192',
  sort: 'smart',
  hideJunk: true,
  keepHistory: true,
  showFinished: true,
  /** Live recordings start from the oldest piece the stream still lists, not the live edge. */
  liveFromStart: false,
});

/** Bounds for how many downloads run at once. */
export const MAX_CONCURRENT_MIN = 1;
export const MAX_CONCURRENT_MAX = 6;

const QUALITIES = ['highest', '1080', '720', '480'];
const AUDIO_QUALITIES = ['320', '192', '128'];
const SORTS = ['smart', 'newest', 'oldest'];
const BOOLS = ['saveAs', 'notify', 'hideJunk', 'keepHistory', 'showFinished', 'liveFromStart'];
const LEGACY_KEYS = ['folder', 'concurrency', 'saveAs'];

function clampInt(v, lo, hi, dflt) {
  const n = typeof v === 'number' ? v : parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/**
 * Fill defaults, clamp ranges, and migrate the pre-0.2 top-level keys
 * (`folder`, `concurrency` → `chunks`, `saveAs`). A nested `settings` object
 * takes precedence over legacy keys.
 * @param {object} raw
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function normalizeSettings(raw) {
  const src = raw || {};
  const legacy = {};
  if ('folder' in src) legacy.folder = src.folder;
  if ('concurrency' in src) legacy.chunks = src.concurrency;
  if ('saveAs' in src) legacy.saveAs = src.saveAs;
  const flat = { ...src, ...legacy, ...(src.settings || {}) };
  delete flat.settings;
  delete flat.concurrency;

  const out = { ...DEFAULT_SETTINGS };
  out.folder = typeof flat.folder === 'string' ? flat.folder : DEFAULT_SETTINGS.folder;
  for (const k of BOOLS) {
    if (typeof flat[k] === 'boolean') out[k] = flat[k];
  }
  out.maxConcurrent = clampInt(flat.maxConcurrent, MAX_CONCURRENT_MIN, MAX_CONCURRENT_MAX, DEFAULT_SETTINGS.maxConcurrent);
  out.chunks = clampInt(flat.chunks, 1, 16, DEFAULT_SETTINGS.chunks);
  out.quality = QUALITIES.includes(flat.quality) ? flat.quality : DEFAULT_SETTINGS.quality;
  out.audioQuality = AUDIO_QUALITIES.includes(String(flat.audioQuality)) ? String(flat.audioQuality) : DEFAULT_SETTINGS.audioQuality;
  out.sort = SORTS.includes(flat.sort) ? flat.sort : DEFAULT_SETTINGS.sort;
  return out;
}

/** Read settings (migrating legacy keys once). */
export async function loadSettings() {
  const got = await chrome.storage.local.get(['settings', ...LEGACY_KEYS]);
  const s = normalizeSettings(got);
  const hasLegacy = LEGACY_KEYS.some((k) => k in got);
  if (!got.settings || hasLegacy) {
    await chrome.storage.local.set({ settings: s });
    if (hasLegacy) await chrome.storage.local.remove(LEGACY_KEYS);
  }
  return s;
}

/** Persist settings (normalized). */
export async function saveSettings(s) {
  const n = normalizeSettings({ settings: s });
  await chrome.storage.local.set({ settings: n });
  return n;
}

/** Call cb(newSettings) whenever settings change in storage. */
export function onSettingsChanged(cb) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) cb(normalizeSettings({ settings: changes.settings.newValue }));
  });
}
