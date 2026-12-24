/**
 * format.js — pure display helpers for the popup (unit-tested in node).
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function humanSize(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '';
  if (bytes < 1) return '0 B';
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
  const s = n >= 100 || i === 0 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, '');
  return s + ' ' + UNITS[i];
}

function rateLabel(kbps) {
  return kbps >= 1000 ? (kbps / 1000).toFixed(1).replace(/\.0$/, '') + ' Mbps' : kbps + ' kbps';
}

/** "MP4 · 1920×1080 · 60fps", "MP3 · 320 kbps", "M4A · English", "MP4 · 2.4 Mbps" */
export function optionLabel(o) {
  const parts = [o.container || 'VIDEO'];
  if (o.width && o.height) parts.push(o.width + '×' + o.height);
  else if (o.height) parts.push(o.height + 'p');
  else if (o.group === 'audio' && o.name) {
    // An MP3 of a dubbed track: bitrate first, so a long name is what gets cut off.
    if (o.mp3Kbps) parts.push(rateLabel(o.mp3Kbps));
    parts.push(o.name);
  }
  else if (o.bitrateKbps) parts.push(rateLabel(o.bitrateKbps));
  if (o.height && o.fps > 30) parts.push(o.fps + 'fps');
  return parts.join(' · ');
}

/** Short label for the closed dropdown: "MP4 1080p", "MP3 192k", "M4A". */
export function optionShort(o) {
  if (!o) return '—';
  if (o.mp3Kbps) return 'MP3 ' + o.mp3Kbps + 'k';
  return o.height ? (o.container || '') + ' ' + o.height + 'p' : (o.container || 'Audio');
}

/** HLS/DASH above this bitrate ask before starting (about 4K). */
const LARGE_KBPS = 20000;
/** HLS/DASH estimated above this ask too: ffmpeg.wasm holds every piece in memory. */
const LARGE_STREAM_BYTES = 1536 * 1024 * 1024;

/** True when starting this option should ask first (a very large stream download). */
export function needsConfirm(source, option) {
  if (!option || source.live || (source.kind !== 'hls' && source.kind !== 'dash')) return false;
  return (option.bitrateKbps || 0) > LARGE_KBPS || (option.sizeBytes || 0) > LARGE_STREAM_BYTES;
}

/** The address "Copy URL" and Details show: the file, the playlist, or the DASH manifest. */
export function optionUrl(source, option) {
  return (option && (option.url || option.hlsVariantUrl || option.dashUrl)) || (source.urls && source.urls[0]) || null;
}

export function formatDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const t = Math.round(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s;
}

export function sizeLabel(o) {
  if (!o || o.sizeBytes == null) return '';
  return (o.sizeIsEstimate ? '≈ ' : '') + humanSize(o.sizeBytes);
}

/** HLS and DASH jobs report pieces done / pieces total; other jobs report bytes. */
const countsPieces = (job) => job.kind === 'hls' || job.kind === 'dash';

/**
 * A recording's line, in pieces the card styles apart. The recorder reports
 * its length every few seconds, and a slow piece can hold a report up for half
 * a minute. So the timer runs by the clock: from the last report
 * (`progress.at`), or from what it showed last (`prev`, `{seconds, at}`),
 * whichever is further on. A report never steps it back, and one behind it (a
 * piece that failed) never stops it.
 * @returns {{saving: boolean, seconds: number, time: string, meta: string}}
 */
export function recordingParts(job, now = Date.now(), prev = null) {
  const p = job.progress || {};
  const reported = p.seconds || 0;
  const shown = prev ? prev.seconds : 0;
  let seconds;
  if (job.stopping) seconds = Math.max(reported, shown); // what it reached
  else {
    const fromReport = reported + (typeof p.at === 'number' ? Math.max(0, now - p.at) / 1000 : 0);
    const fromShown = prev ? shown + Math.max(0, now - prev.at) / 1000 : 0;
    seconds = Math.max(fromReport, fromShown);
  }
  const time = formatDuration(Math.floor(seconds));
  if (job.stopping) return { saving: true, seconds, time, meta: '' };
  const meta = [p.bytes ? humanSize(p.bytes) : '', p.part > 1 ? 'part ' + p.part : ''].filter(Boolean).join(' · ');
  return { saving: false, seconds, time, meta };
}

/** Text under a card's progress bar. */
export function progressText(job) {
  const p = job.progress || {};
  switch (job.state) {
    case 'queued': return 'Waiting…';
    case 'muxing': {
      if (!(job.option && job.option.mp3Kbps)) return 'Muxing…';
      const r = p.ratio;
      return 'Converting to MP3…' + (typeof r === 'number' && r > 0 && r <= 1 ? ' ' + Math.round(r * 100) + '%' : '');
    }
    case 'saving': return 'Saving…';
    case 'running':
      if (countsPieces(job)) {
        return p.total ? p.done + '/' + p.total + ' segments' + (p.bytes ? ' · ' + humanSize(p.bytes) : '') : 'Starting…';
      }
      if (!p.bytes) return 'Starting…';
      return humanSize(p.bytes) + (p.total ? ' of ' + humanSize(p.total) : '');
    default: return '';
  }
}

/** 0–1 progress fraction, or null when indeterminate. */
export function progressFraction(job) {
  const p = job.progress || {};
  if (job.state === 'muxing' && typeof p.ratio === 'number' && p.ratio > 0 && p.ratio <= 1) return p.ratio;
  if (job.state === 'muxing' || job.state === 'saving') return 1;
  if (job.state !== 'running' || !p.total) return null;
  return countsPieces(job) ? p.done / p.total : p.bytes / p.total;
}

/** The popup's full height, the same as in popup.css. Browsers allow no more. */
const FULL_HEIGHT = 600;
/** Height of the tab strip and toolbar above the popup: 80px in Chromium, 81px in Firefox. */
const BROWSER_TOP = 80;

/**
 * How tall the popup may be on a screen with this much free height. On a short
 * one (1080p at 200% has 540px) a taller page would put the footer out of sight.
 */
export function maxPopupHeight(availHeight) {
  if (!availHeight) return FULL_HEIGHT;
  return Math.min(FULL_HEIGHT, Math.max(300, availHeight - BROWSER_TOP));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "just now", "5 min ago", "3 h ago", "yesterday", else "7 Dec". */
export function relativeTime(ts, now = Date.now()) {
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 24 * 3600) return Math.floor(s / 3600) + ' h ago';
  if (s < 48 * 3600) return 'yesterday';
  const d = new Date(ts);
  return d.getDate() + ' ' + MONTHS[d.getMonth()];
}
