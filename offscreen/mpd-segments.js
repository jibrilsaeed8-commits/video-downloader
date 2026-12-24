/**
 * mpd-segments.js — the pieces of one quality of a finished (static) DASH
 * manifest, and the byte ranges a one-file quality is fetched in.
 */

import { child, kids } from './xml-lite.js';
import { num, resolve, manifest, representations, segmentNodes, inherited, fillTemplate } from './mpd-manifest.js';

// =============================================================================
// Segment lists
// =============================================================================

/** `"800-1799"` → `{offset: 800, length: 1000}`. */
function rangeOf(s) {
  const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(s || '');
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return b >= a ? { offset: a, length: b - a + 1 } : null;
}

/**
 * Most pieces one quality may list (about 55 hours of 1 s pieces). A broken or
 * hostile manifest can ask for billions: refuse it rather than run out of memory.
 */
const MAX_PIECES = 200000;
/** Slack for float rounding when a duration is divided into a whole number of pieces. */
const COUNT_EPS = 1e-9;

function tooManyPieces() {
  return new Error('This DASH quality lists too many pieces');
}

function templateSegments(m, x, nodes) {
  const timescale = num(inherited(nodes, 'timescale')) || 1;
  const startNumber = num(inherited(nodes, 'startNumber'));
  const first = startNumber != null ? startNumber : 1;
  const media = inherited(nodes, 'media');
  const init = inherited(nodes, 'initialization');
  const vars = { RepresentationID: x.rep.attrs.id || '', Bandwidth: x.rep.attrs.bandwidth || '' };
  const url = (tpl, extra) => resolve(fillTemplate(tpl, { ...vars, ...extra }), x.base);
  const segments = [];
  if (init) segments.push({ url: url(init, {}) });
  if (!media) return segments;

  // Timeline times include presentationTimeOffset: so does the period end.
  const pto = num(inherited(nodes, 'presentationTimeOffset')) || 0;
  const end = m.duration != null ? pto + m.duration * timescale : null;
  const timelineNode = nodes.map((n) => child(n, 'SegmentTimeline')).find(Boolean);
  if (timelineNode) {
    const S = kids(timelineNode, 'S');
    let t = 0;
    let number = first;
    S.forEach((s, i) => {
      if (s.attrs.t !== undefined) t = num(s.attrs.t) || 0;
      const d = num(s.attrs.d);
      if (!d) return;
      let r = num(s.attrs.r) || 0;
      if (r < 0) {
        const next = S[i + 1] && num(S[i + 1].attrs.t);
        const stop = next != null ? next : end;
        r = stop != null ? Math.max(0, Math.ceil((stop - t) / d - COUNT_EPS) - 1) : 0;
      }
      if (segments.length + r + 1 > MAX_PIECES) throw tooManyPieces();
      for (let k = 0; k <= r; k++) {
        segments.push({ url: url(media, { Number: number, Time: t }) });
        number++;
        t += d;
      }
    });
    return segments;
  }

  const duration = num(inherited(nodes, 'duration'));
  if (!duration || end == null) return segments;
  const endNumber = num(inherited(nodes, 'endNumber'));
  let count = Math.ceil((end - pto) / duration - COUNT_EPS);
  if (endNumber != null) count = Math.min(count, endNumber - first + 1);
  if (count > MAX_PIECES) throw tooManyPieces();
  for (let k = 0; k < count; k++) {
    segments.push({ url: url(media, { Number: first + k, Time: k * duration }) });
  }
  return segments;
}

function listSegments(x, nodes) {
  const segments = [];
  const initNode = nodes.map((n) => child(n, 'Initialization')).find(Boolean);
  if (initNode) {
    const range = rangeOf(initNode.attrs.range);
    const seg = { url: initNode.attrs.sourceURL ? resolve(initNode.attrs.sourceURL, x.base) : x.base };
    if (range) seg.byteRange = range;
    segments.push(seg);
  }
  const withUrls = nodes.find((n) => kids(n, 'SegmentURL').length) || nodes[0];
  for (const su of kids(withUrls, 'SegmentURL')) {
    const seg = { url: su.attrs.media ? resolve(su.attrs.media, x.base) : x.base };
    const range = rangeOf(su.attrs.mediaRange);
    if (range) seg.byteRange = range;
    segments.push(seg);
  }
  return segments;
}

/**
 * The pieces of one quality, init first.
 * @param {string} text  the .mpd document
 * @param {string} mpdUrl
 * @param {string} key  a `Rep.key` from parseMpd
 * @returns {{segments: Array<{url: string, byteRange?: {offset: number, length: number}}>, wholeFile: boolean}}
 *   wholeFile: one file (SegmentBase / bare BaseURL); the caller may split it into ranges.
 */
export function mpdSegments(text, mpdUrl, key) {
  const m = manifest(text, mpdUrl);
  const [p, a, r] = String(key).split('/').map(Number);
  const x = p === m.periodIndex ? representations(m).find((y) => y.a === a && y.r === r) : null;
  if (!x) throw new Error('Unknown DASH quality');

  const template = segmentNodes(m, x, 'SegmentTemplate');
  const list = segmentNodes(m, x, 'SegmentList');
  let segments;
  let wholeFile = false;
  if (template.length) segments = templateSegments(m, x, template);
  else if (list.length) segments = listSegments(x, list);
  else { segments = [{ url: x.base }]; wholeFile = true; }

  const hasInit = template.length
    ? Boolean(inherited(template, 'initialization'))
    : list.length > 0 && list.some((n) => child(n, 'Initialization'));
  const mediaPieces = segments.length - (hasInit ? 1 : 0);
  if (mediaPieces < 1 || segments.some((s) => !s.url)) throw new Error('DASH quality has no segments');
  return { segments, wholeFile };
}

/** A one-file DASH quality is fetched in ranges of this many bytes. */
const DASH_RANGE_BYTES = 4 * 1024 * 1024;

/** Byte ranges covering `[0, size)`, `chunk` bytes each (the last may be shorter). */
export function splitRanges(url, size, chunk = DASH_RANGE_BYTES) {
  const out = [];
  for (let offset = 0; offset < size; offset += chunk) {
    out.push({ url, byteRange: { offset, length: Math.min(chunk, size - offset) } });
  }
  return out;
}

export { MAX_PIECES, COUNT_EPS, tooManyPieces, listSegments };
