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

/** "MP4 · 1920×1080", "M4A · 128 kbps", "M4A · English", "MP4" */
export function optionLabel(o) {
  const parts = [o.container || 'VIDEO'];
  if (o.width && o.height) parts.push(o.width + '×' + o.height);
  else if (o.height) parts.push(o.height + 'p');
  else if (o.group === 'audio' && o.name) parts.push(o.name);
  else if (o.group === 'audio' && o.bitrateKbps) parts.push(o.bitrateKbps + ' kbps');
  return parts.join(' · ');
}

/** Short label for the closed dropdown: "MP4 1080p", "M4A". */
export function optionShort(o) {
  if (!o) return '—';
  return o.height ? (o.container || '') + ' ' + o.height + 'p' : (o.container || 'Audio');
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

/** Text under a card's progress bar. */
export function progressText(job) {
  const p = job.progress || {};
  switch (job.state) {
    case 'queued': return 'Waiting…';
    case 'muxing': return 'Muxing…';
    case 'saving': return 'Saving…';
    case 'running':
      if (job.kind === 'hls') {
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
  if (job.state === 'muxing' || job.state === 'saving') return 1;
  if (job.state !== 'running' || !p.total) return null;
  return job.kind === 'hls' ? p.done / p.total : p.bytes / p.total;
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
