/**
 * mpd-parser.js — a small MPEG-DASH manifest (.mpd) reader with no DOM, so it
 * runs in the service worker (no DOMParser there), the offscreen document and
 * node tests alike. It reads only what the extension needs: the qualities of
 * the longest period, their base URLs and segment layouts, and the DRM / live
 * flags.
 */

// =============================================================================
// XML
// =============================================================================

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** `mpd:Period` → `Period`. */
const localName = (n) => n.slice(n.indexOf(':') + 1);

const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/**
 * Attributes of a start tag, one pass (a regex here backtracks badly on long
 * unquoted or unclosed values). Unquoted values run to the next space.
 */
function readAttrs(rest, attrs) {
  const n = rest.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSpace(rest[i])) i++;
    const nameStart = i;
    while (i < n && !isSpace(rest[i]) && rest[i] !== '=') i++;
    const name = rest.slice(nameStart, i);
    while (i < n && isSpace(rest[i])) i++;
    if (rest[i] !== '=') continue; // a name with no value
    i++;
    while (i < n && isSpace(rest[i])) i++;
    let value;
    const q = rest[i];
    if (q === '"' || q === "'") {
      const e = rest.indexOf(q, i + 1);
      value = rest.slice(i + 1, e < 0 ? n : e);
      i = e < 0 ? n : e + 1;
    } else {
      const s = i;
      while (i < n && !isSpace(rest[i])) i++;
      value = rest.slice(s, i);
    }
    if (name) attrs[localName(name)] = decode(value);
  }
}

/**
 * A forgiving XML tokenizer: elements, attributes, text. Prefixes are dropped
 * from element and attribute names; `<?…?>`, comments and `<!DOCTYPE>` are
 * skipped; CDATA is text.
 * @param {string} text
 * @returns {{name: string, attrs: object, children: object[], text: string}} a `#root` node
 */
export function parseXml(text) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const top = stack[stack.length - 1];
    const lt = text.indexOf('<', i);
    if (lt < 0) { top.text += decode(text.slice(i)); break; }
    if (lt > i) top.text += decode(text.slice(i, lt));
    if (text.startsWith('<!--', lt)) {
      const e = text.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const e = text.indexOf(']]>', lt + 9);
      top.text += text.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    const c1 = text[lt + 1];
    if (c1 === '?' || c1 === '!') {
      const e = text.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (c1 === '/') {
      const e = text.indexOf('>', lt + 2);
      const name = localName(text.slice(lt + 2, e < 0 ? n : e).trim());
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; break; }
      }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // Start tag: find its '>' outside quoted attribute values.
    let j = lt + 1;
    let quote = null;
    for (; j < n; j++) {
      const c = text[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    let body = text.slice(lt + 1, j);
    const selfClosing = body.endsWith('/');
    if (selfClosing) body = body.slice(0, -1);
    const m = /^\s*([^\s/>]+)/.exec(body);
    i = j + 1;
    if (!m) continue;
    const node = { name: localName(m[1]), attrs: {}, children: [], text: '' };
    readAttrs(body.slice(m[0].length), node.attrs);
    top.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

const child = (node, name) => (node && node.children.find((c) => c.name === name)) || null;
const kids = (node, name) => (node ? node.children.filter((c) => c.name === name) : []);

function hasDescendant(node, name) {
  for (const c of node.children) if (c.name === name || hasDescendant(c, name)) return true;
  return false;
}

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

function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch { return null; }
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
 *   video: object[], audio: object[], hosts: string[]}}
 */
export function parseMpd(text, mpdUrl) {
  const m = manifest(text, mpdUrl);
  const video = [];
  const audio = [];
  const hosts = new Set();
  for (const x of representations(m)) {
    const mimeType = x.attr('mimeType') || null;
    const codecs = x.attr('codecs') || null;
    const type = trackType(x.attr('contentType'), mimeType, codecs);
    if (!type) continue;
    const role = child(x.rep, 'Role') || child(x.set, 'Role');
    const label = child(x.rep, 'Label') || child(x.set, 'Label');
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
      label: (label && label.text.trim()) || x.attr('label') || null,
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
    hosts: [...hosts],
  };
}

// =============================================================================
// Segment lists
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

// =============================================================================
// Piece addresses (so the sniffer can tell a DASH piece from a whole video file)
// =============================================================================

const PIECE_NUM = 'VDLPIECENUM7';
const MAX_EXACT_PIECES = 5000;
const MAX_PIECE_PATTERNS = 500;
/** More placeholders than this in one part of an address: no pattern (real templates have 1–2). */
const MAX_PLACEHOLDERS = 4;

function httpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch { return null; }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An anchored pattern for text with placeholders: each becomes a digit run.
 * Digit runs next to each other (or to literal digits) merge into one, so
 * matching stays linear.
 */
function digitPattern(text) {
  const parts = text.split(PIECE_NUM);
  if (parts.length - 1 > MAX_PLACEHOLDERS) return null;
  const re = parts.map(escapeRe).join('\\d+').replace(/(?:\\d\+|\d)*\\d\+(?:\\d\+|\d)*/g, '\\d+');
  return '^' + re + '$';
}

/**
 * A template as `{path, query}`: `path` matches `origin + path`; each
 * `[name, pattern]` of `query` must match one value of that query parameter.
 * Placeholders `$Number$` / `$Time$` become digit runs.
 */
function templatePattern(tpl, x) {
  const filled = fillTemplate(tpl, {
    RepresentationID: x.rep.attrs.id || '', Bandwidth: x.rep.attrs.bandwidth || '',
    Number: PIECE_NUM, Time: PIECE_NUM,
  });
  const u = httpUrl(resolve(filled, x.base));
  const path = u && digitPattern(u.origin + u.pathname);
  if (!path) return null;
  const query = [];
  for (const [name, value] of u.searchParams) {
    const q = digitPattern(value);
    if (!q) return null;
    query.push([name, q]);
  }
  return { path, query };
}

/**
 * The addresses a player fetches for this manifest, over every period and
 * quality: templates as patterns (at most 500), lists and whole files as exact
 * addresses (at most 5000). An address that has a query keeps it: only that
 * query identifies the piece. Plain data, so it can be stored with the probe.
 * @param {string} text  the .mpd document
 * @param {string} mpdUrl
 * @returns {{exact: string[], patterns: Array<{path: string, query: string[][]}>}}  never throws
 */
export function dashPieces(text, mpdUrl) {
  const exact = new Set();
  const patterns = new Map();
  const addExact = (url) => {
    const u = url && httpUrl(url);
    if (u && exact.size < MAX_EXACT_PIECES) exact.add(u.origin + u.pathname + u.search);
  };
  try {
    const mpd = mpdRoot(text);
    const mpdBase = baseOf(mpd, mpdUrl);
    for (const period of kids(mpd, 'Period')) {
      const m = { period, periodBase: baseOf(period, mpdBase) };
      for (const x of representations(m)) {
        const template = segmentNodes(m, x, 'SegmentTemplate');
        const list = segmentNodes(m, x, 'SegmentList');
        if (template.length) {
          for (const k of ['media', 'initialization']) {
            const tpl = inherited(template, k);
            const pattern = tpl && templatePattern(tpl, x);
            if (pattern && patterns.size < MAX_PIECE_PATTERNS) patterns.set(JSON.stringify(pattern), pattern);
          }
        } else if (list.length) {
          for (const seg of listSegments(x, list)) addExact(seg.url);
        } else {
          addExact(x.base);
        }
      }
    }
  } catch { /* not a manifest: no pieces */ }
  return { exact: [...exact], patterns: [...patterns.values()] };
}

const compiledPieces = new WeakMap();

function compilePieces(pieces) {
  const exact = new Map(); // origin + path → required query pairs, one list per address
  for (const a of pieces.exact || []) {
    const u = httpUrl(a);
    if (!u) continue;
    const key = u.origin + u.pathname;
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push([...u.searchParams]);
  }
  const patterns = [];
  for (const p of pieces.patterns || []) {
    if (!p || typeof p.path !== 'string' || !Array.isArray(p.query)) continue;
    try {
      patterns.push({ path: new RegExp(p.path), query: p.query.map(([name, re]) => [name, new RegExp(re)]) });
    } catch { /* skip a broken pattern */ }
  }
  return { exact, patterns };
}

/**
 * True if `url` is one of the manifest's pieces (fragment ignored; extra query
 * parameters, e.g. a token the player adds, are allowed).
 * @param {string} url
 * @param {{exact: string[], patterns: object[]}|null|undefined} pieces  from dashPieces
 */
export function matchesDashPiece(url, pieces) {
  if (!pieces) return false;
  const u = httpUrl(url);
  if (!u) return false;
  let c = compiledPieces.get(pieces);
  if (!c) {
    c = compilePieces(pieces);
    compiledPieces.set(pieces, c);
  }
  const key = u.origin + u.pathname;
  const has = (name, ok) => u.searchParams.getAll(name).some(ok);
  const lists = c.exact.get(key);
  if (lists && lists.some((q) => q.every(([name, value]) => has(name, (v) => v === value)))) return true;
  return c.patterns.some((p) => p.path.test(key) && p.query.every(([name, re]) => has(name, (v) => re.test(v))));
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
