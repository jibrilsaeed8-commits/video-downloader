/**
 * mpd-live.js — the pieces of one quality of a live (dynamic) DASH manifest
 * that can be fetched now, placed from the manifest clock.
 */

import { child, kids } from './xml-lite.js';
import {
  isoDuration, num, resolve, baseOf, mpdRoot, periodDurations, representations,
  segmentNodes, inherited, fillTemplate,
} from './mpd-manifest.js';
import { MAX_PIECES, COUNT_EPS, tooManyPieces, listSegments } from './mpd-segments.js';

// =============================================================================
// Live manifests
// =============================================================================

/** How far a live window may reach back when the manifest sets no time-shift depth, and at most. */
const LIVE_DEFAULT_DEPTH_SECONDS = 3600;
const LIVE_MAX_DEPTH_SECONDS = 6 * 3600;

/** Where period `i` starts, in seconds from the presentation start. */
function periodStart(mpd, periods, i) {
  const durations = periodDurations(mpd, periods);
  let prevEnd = 0;
  for (let k = 0; k <= i; k++) {
    const own = isoDuration(periods[k].attrs.start);
    const start = own != null ? own : prevEnd;
    if (k === i) return start;
    prevEnd = start + (durations[k] || 0);
  }
  return 0;
}

/**
 * The pieces of one quality of a live manifest that can be fetched at `nowMs`,
 * init first, each numbered (`seq`) so a recorder can tell new pieces from
 * ones it has. The quality is looked up in the newest period by its set and
 * position (`key` from parseMpd), so a new period keeps the same quality.
 * A numbered template is placed from the manifest clock (availabilityStartTime)
 * and kept one piece behind the newest, so a few seconds of clock skew don't
 * ask for pieces not made yet. A manifest that turned static (the stream
 * ended) lists all its pieces, with `live: false`.
 * @param {string} text
 * @param {string} mpdUrl
 * @param {string} key  a `Rep.key` from parseMpd
 * @param {number} [nowMs]
 * @returns {{segments: Array<{url: string, seq?: number, duration?: number, init?: true,
 *   byteRange?: {offset: number, length: number}}>, targetDuration: number,
 *   live: boolean, updateSeconds: number|null}}
 */
export function mpdLiveSegments(text, mpdUrl, key, nowMs = Date.now()) {
  const mpd = mpdRoot(text);
  const live = mpd.attrs.type === 'dynamic';
  const periods = kids(mpd, 'Period');
  if (!periods.length) throw new Error('DASH manifest has no periods');
  const index = periods.length - 1;
  const period = periods[index];
  const m = {
    mpd, period, periodIndex: index,
    duration: periodDurations(mpd, periods)[index],
    periodBase: baseOf(period, baseOf(mpd, mpdUrl)),
  };
  const [, a, r] = String(key).split('/').map(Number);
  const x = representations(m).find((y) => y.a === a && y.r === r);
  if (!x) throw new Error('Unknown DASH quality');

  const template = segmentNodes(m, x, 'SegmentTemplate');
  const list = segmentNodes(m, x, 'SegmentList');
  let out;
  if (template.length) {
    const clock = { live, nowSec: nowMs / 1000, startSec: periodStart(mpd, periods, index) };
    out = liveTemplate(m, x, template, clock);
  } else if (list.length) {
    out = liveList(x, list);
  } else {
    throw new Error('This live stream can\'t be recorded');
  }
  if (!out.segments.some((s) => !s.init)) throw new Error('DASH quality has no segments');
  return { ...out, live, updateSeconds: isoDuration(mpd.attrs.minimumUpdatePeriod) };
}

function liveTemplate(m, x, nodes, clock) {
  const timescale = num(inherited(nodes, 'timescale')) || 1;
  const startNumber = num(inherited(nodes, 'startNumber'));
  const first = startNumber != null ? startNumber : 1;
  const media = inherited(nodes, 'media');
  const init = inherited(nodes, 'initialization');
  const vars = { RepresentationID: x.rep.attrs.id || '', Bandwidth: x.rep.attrs.bandwidth || '' };
  const url = (tpl, extra) => resolve(fillTemplate(tpl, { ...vars, ...extra }), x.base);
  const pto = num(inherited(nodes, 'presentationTimeOffset')) || 0;
  const segments = [];
  if (init) segments.push({ url: url(init, {}), init: true });
  if (!media) return { segments, targetDuration: 0 };

  const ast = Date.parse(m.mpd.attrs.availabilityStartTime || '');
  const elapsed = Number.isFinite(ast) ? clock.nowSec - ast / 1000 - clock.startSec : null;

  const timelineNode = nodes.map((n) => child(n, 'SegmentTimeline')).find(Boolean);
  if (timelineNode) {
    const S = kids(timelineNode, 'S');
    const end = !clock.live && m.duration != null ? pto + m.duration * timescale
      : elapsed != null ? pto + elapsed * timescale : null;
    let t = 0;
    let number = first;
    let target = 0;
    S.forEach((s, i) => {
      if (s.attrs.t !== undefined) t = num(s.attrs.t) || 0;
      const d = num(s.attrs.d);
      if (!d) return;
      let r = num(s.attrs.r) || 0;
      if (r < 0) {
        const next = S[i + 1] && num(S[i + 1].attrs.t);
        const stop = next != null ? next : end;
        r = stop != null ? Math.max(0, Math.floor((stop - t) / d + COUNT_EPS) - 1) : 0;
      }
      if (segments.length + r + 1 > MAX_PIECES) throw tooManyPieces();
      target = Math.max(target, d / timescale);
      for (let k = 0; k <= r; k++) {
        segments.push({ url: url(media, { Number: number, Time: t }), seq: number, duration: d / timescale });
        number++;
        t += d;
      }
    });
    return { segments, targetDuration: target };
  }

  const duration = num(inherited(nodes, 'duration'));
  if (!duration) throw new Error('This live stream can\'t be recorded');
  const secs = duration / timescale;
  const endNumber = num(inherited(nodes, 'endNumber'));
  let from;
  let to; // piece indexes, inclusive
  if (clock.live) {
    if (elapsed == null) throw new Error('This live stream has no clock to find its newest piece');
    to = Math.floor(elapsed / secs + COUNT_EPS) - 2;
    const tsbd = isoDuration(m.mpd.attrs.timeShiftBufferDepth);
    const depth = Math.min(tsbd != null ? tsbd : LIVE_DEFAULT_DEPTH_SECONDS, LIVE_MAX_DEPTH_SECONDS);
    from = Math.max(0, to - Math.max(1, Math.round(depth / secs)) + 1);
  } else {
    if (m.duration == null) throw new Error('DASH quality has no segments');
    from = 0;
    to = Math.ceil(m.duration / secs - COUNT_EPS) - 1;
  }
  if (endNumber != null) to = Math.min(to, endNumber - first);
  if (to - from + 1 > MAX_PIECES) throw tooManyPieces();
  for (let k = from; k <= to; k++) {
    segments.push({ url: url(media, { Number: first + k, Time: pto + k * duration }), seq: first + k, duration: secs });
  }
  return { segments, targetDuration: secs };
}

function liveList(x, nodes) {
  const all = listSegments(x, nodes);
  const hasInit = nodes.some((n) => child(n, 'Initialization'));
  const timescale = num(inherited(nodes, 'timescale')) || 1;
  const secs = (num(inherited(nodes, 'duration')) || 0) / timescale;
  const startNumber = num(inherited(nodes, 'startNumber'));
  const first = startNumber != null ? startNumber : 1;
  const segments = all.map((s, i) => {
    if (hasInit && i === 0) return { ...s, init: true };
    return { ...s, seq: first + i - (hasInit ? 1 : 0), duration: secs };
  });
  return { segments, targetDuration: secs };
}
