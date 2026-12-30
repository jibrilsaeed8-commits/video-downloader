/**
 * mpd-manifest.js — reads a DASH manifest's chosen period and its qualities
 * (parseMpd), plus the value and node helpers the segment readers share.
 */

import { parseXml, child, kids, hasDescendant } from './xml-lite.js';
import { hostOf } from './http-helpers.js';

// =============================================================================
// Values
// =============================================================================

const ISO = /^\s*P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?\s*$/;

/**
 * Seconds from an ISO 8601 duration (`PT1H2M3.5S`, `P1DT1S`); null if not one.
 * @param {string} s
 * @returns {number|null}
 */
export function isoDuration(s) {
  if (typeof s !== 'string') return null;
  const m = ISO.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = m.slice(1).map((v) => (v ? parseFloat(v) : 0));
  return y * 365 * 86400 + mo * 30 * 86400 + d * 86400 + h * 3600 + mi * 60 + sec;
}

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** `30000/1001` → 29.97, `25` → 25. */
function frameRateOf(v) {
  if (!v) return null;
  const [a, b] = String(v).split('/');
  const r = b ? Number(a) / Number(b) : Number(a);
  return Number.isFinite(r) && r > 0 ? Math.round(r * 100) / 100 : null;
}

function resolve(url, base) {
  try { return new URL(url, base).href; } catch { return null; }
}

/** The node's own `BaseURL` resolved against the parent's base, else the parent's base. */
function baseOf(node, parentBase) {
  const b = child(node, 'BaseURL');
  const t = b && b.text.trim();
  return (t && resolve(t, parentBase)) || parentBase;
}

const AUDIO_CODECS = /^(mp4a|opus|vorbis|ac-3|ec-3|flac|mp3|dtsc|alac)/i;
const VIDEO_CODECS = /^(avc|hvc|hev|vp0|vp8|vp9|av01|mp4v|dvh)/i;

function trackType(contentType, mimeType, codecs) {
  if (contentType === 'video' || contentType === 'audio') return contentType;
  if (contentType) return null; // text, image…
  if (mimeType) {
    if (mimeType.startsWith('video/')) return 'video';
    if (mimeType.startsWith('audio/')) return 'audio';
    return null;
  }
  if (codecs && VIDEO_CODECS.test(codecs)) return 'video';
  if (codecs && AUDIO_CODECS.test(codecs)) return 'audio';
  return null;
}

/** A subtitle track: a text set, a text or TTML file, or either packed in MP4. */
function isText(contentType, mimeType, codecs) {
  if (contentType) return contentType === 'text';
  return /^text\/|^application\/ttml/i.test(mimeType || '') || /^(wvtt|stpp)/i.test(codecs || '');
}

function familyOf(mimeType) {
  if (/^(video|audio)\/mp4$/i.test(mimeType || '')) return 'mp4';
  if (/^(video|audio)\/webm$/i.test(mimeType || '')) return 'webm';
  return null;
}

// =============================================================================
// Manifest
// =============================================================================

function mpdRoot(text) {
  const mpd = typeof text === 'string' ? child(parseXml(text), 'MPD') : null;
  if (!mpd) throw new Error('Not a DASH manifest');
  return mpd;
}

/** Each period's length in seconds (null if unknown). */
function periodDurations(mpd, periods) {
  const total = isoDuration(mpd.attrs.mediaPresentationDuration);
  let prevEnd = 0; // a period with no @start starts where the previous one ends
  return periods.map((p, i) => {
    const ownStart = isoDuration(p.attrs.start);
    const start = ownStart != null ? ownStart : prevEnd;
    let d = isoDuration(p.attrs.duration);
    if (d == null) {
      const next = periods[i + 1] && isoDuration(periods[i + 1].attrs.start);
      d = next != null ? next - start : total != null ? total - start : null;
    }
    if (d != null) prevEnd = start + d;
    return d;
  });
}

/**
 * The period used: the longest (short ones are usually ads or idents). A live
 * manifest uses its newest period, the one being added to.
 */
function choosePeriod(mpd) {
  const periods = kids(mpd, 'Period');
  if (!periods.length) throw new Error('DASH manifest has no periods');
  const durations = periodDurations(mpd, periods);
  if (mpd.attrs.type === 'dynamic') {
    const last = periods.length - 1;
    return { period: periods[last], index: last, duration: durations[last] };
  }
  let index = 0;
  durations.forEach((d, i) => { if ((d || 0) > (durations[index] || 0)) index = i; });
  return { period: periods[index], index, duration: durations[index] };
}

/** Context shared by the readers: the chosen period's nodes and bases. */
function manifest(text, mpdUrl) {
  const mpd = mpdRoot(text);
  const { period, index, duration } = choosePeriod(mpd);
  const mpdBase = baseOf(mpd, mpdUrl);
  const periodBase = baseOf(period, mpdBase);
  return {
    mpd, period, periodIndex: index,
    duration: duration != null ? duration : isoDuration(mpd.attrs.mediaPresentationDuration),
    periodBase,
  };
}

/** Every Representation of the chosen period, with its inherited attributes. */
function representations(m) {
  const out = [];
  kids(m.period, 'AdaptationSet').forEach((set, a) => {
    const setBase = baseOf(set, m.periodBase);
    kids(set, 'Representation').forEach((rep, r) => {
      const attr = (k) => (rep.attrs[k] !== undefined ? rep.attrs[k] : set.attrs[k]);
      out.push({ set, rep, a, r, attr, base: baseOf(rep, setBase) });
    });
  });
  return out;
}

/** The segment-info element of a kind for a representation: Representation, else set, else period. */
function segmentNodes(m, x, name) {
  return [child(x.rep, name), child(x.set, name), child(m.period, name)].filter(Boolean);
}

function repHosts(m, x) {
  const hosts = new Set();
  const h = hostOf(x.base);
  if (h) hosts.add(h);
  for (const t of segmentNodes(m, x, 'SegmentTemplate')) {
    for (const k of ['media', 'initialization']) {
      const u = t.attrs[k] && resolve(t.attrs[k].replace(/\$[^$]*\$/g, '0'), x.base);
      const th = u && hostOf(u);
      if (th) hosts.add(th);
    }
  }
  return [...hosts];
}

/**
 * @param {string} text  the .mpd document
 * @param {string} mpdUrl
 * @returns {{live: boolean, encrypted: boolean, duration: number|null, periodIndex: number,
 *   video: object[], audio: object[], subtitles: object[], hosts: string[]}}
 *   A subtitle's `url` is null when it comes in pieces: use mpdSegments with its `key`.
 */
export function parseMpd(text, mpdUrl) {
  const m = manifest(text, mpdUrl);
  const video = [];
  const audio = [];
  const subtitles = [];
  const hosts = new Set();
  for (const x of representations(m)) {
    const mimeType = x.attr('mimeType') || null;
    const codecs = x.attr('codecs') || null;
    const type = trackType(x.attr('contentType'), mimeType, codecs);
    const role = child(x.rep, 'Role') || child(x.set, 'Role');
    const label = child(x.rep, 'Label') || child(x.set, 'Label');
    const name = (label && label.text.trim()) || x.attr('label') || null;
    if (isText(x.attr('contentType'), mimeType, codecs)) {
      const lang = x.attr('lang') || null;
      const roles = [...kids(x.set, 'Role'), ...kids(x.rep, 'Role')].map((n) => n.attrs.value);
      const pieces = ['SegmentTemplate', 'SegmentList'].some((n) => segmentNodes(m, x, n).length);
      for (const h of repHosts(m, x)) hosts.add(h);
      const nodes = ['SegmentTemplate', 'SegmentList', 'SegmentBase'].flatMap((n) => segmentNodes(m, x, n));
      const timeOffset = num(inherited(nodes, 'presentationTimeOffset')) / (num(inherited(nodes, 'timescale')) || 1);
      subtitles.push({
        url: pieces ? null : x.base,
        lang,
        name: name || lang || 'subtitles',
        isDefault: roles.includes('main'),
        forced: roles.includes('forced-subtitle'),
        key: `${m.periodIndex}/${x.a}/${x.r}`,
        mimeType,
        codecs,
        ...(timeOffset ? { timeOffset } : {}),
      });
      continue;
    }
    if (!type) continue;
    const rep = {
      key: `${m.periodIndex}/${x.a}/${x.r}`,
      id: x.rep.attrs.id || null,
      bandwidth: num(x.rep.attrs.bandwidth),
      width: num(x.attr('width')),
      height: num(x.attr('height')),
      frameRate: frameRateOf(x.attr('frameRate')),
      codecs,
      mimeType,
      family: familyOf(mimeType),
      lang: x.attr('lang') || null,
      role: role ? role.attrs.value || null : null,
      label: name,
      setIndex: x.a,
    };
    for (const h of repHosts(m, x)) hosts.add(h);
    (type === 'video' ? video : audio).push(rep);
  }
  return {
    live: m.mpd.attrs.type === 'dynamic',
    encrypted: hasDescendant(m.period, 'ContentProtection') || kids(m.mpd, 'ContentProtection').length > 0,
    duration: m.duration,
    periodIndex: m.periodIndex,
    video,
    audio,
    subtitles,
    hosts: [...hosts],
  };
}

// =============================================================================
// Shared by the segment readers
// =============================================================================

/** One attribute from the most specific node that has it. */
function inherited(nodes, k) {
  for (const n of nodes) if (n.attrs[k] !== undefined) return n.attrs[k];
  return undefined;
}

/** `$RepresentationID$`, `$Number%05d$`, `$Time$`, `$Bandwidth$`, `$$`. */
function fillTemplate(tpl, vars) {
  return tpl.replace(/\$(RepresentationID|Number|Time|Bandwidth|)(?:%0(\d+)d)?\$/g, (m, id, width) => {
    if (id === '') return '$';
    const v = vars[id];
    if (v === undefined || v === null) return m;
    const s = String(v);
    return width && id !== 'RepresentationID' ? s.padStart(Number(width), '0') : s;
  });
}

export {
  num, resolve, baseOf, mpdRoot, periodDurations, manifest, representations,
  segmentNodes, inherited, fillTemplate,
};
