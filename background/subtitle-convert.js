/**
 * subtitle-convert.js — subtitle pieces, whatever their packing, → one WebVTT
 * file. A piece is plain WebVTT, a TTML document, or MP4 (an init and/or
 * fragments) carrying either of them as `wvtt` or `stpp`.
 */

const TIMING = /^(?:\d+:)?\d{2}:\d{2}\.\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}\.\d{3}/;
const unsupported = () => new Error('This subtitle format is not supported.');

const toMs = (h, m, s, ms) => ((+(h || 0) * 60 + +m) * 60 + +s) * 1000 + +ms;
const pad = (n, width = 2) => String(n).padStart(width, '0');
const stamp = (t) => `${pad(Math.floor(t / 3600000))}:${pad(Math.floor(t / 60000) % 60)}:${pad(Math.floor(t / 1000) % 60)}.${pad(t % 1000, 3)}`;
const utf8 = (bytes) => new TextDecoder().decode(bytes);
const cueText = ({ start, end, settings, text }) => `${stamp(start)} --> ${stamp(end)}${settings ? ' ' + settings : ''}\n${text}`;
const asVtt = (cues) => ['WEBVTT', ...cues.map(cueText)].join('\n\n') + '\n';

// ---- WebVTT ----------------------------------------------------------------

/** How far a piece's X-TIMESTAMP-MAP moves its cues, in ms (0 without one). */
function mapOffset(header) {
  const map = /X-TIMESTAMP-MAP=(.+)/.exec(header);
  const mpegts = map && /MPEGTS:(\d+)/.exec(map[1]);
  const local = map && /LOCAL:(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/.exec(map[1]);
  return mpegts && local ? Math.round(+mpegts[1] / 90) - toMs(...local.slice(1)) : 0;
}

/**
 * WebVTT pieces → one file. Times are relative to the first piece's timestamp
 * mapping; `shiftMs` is taken off them.
 */
export function mergeVtt(pieces, shiftMs = 0) {
  const styles = new Set();
  const cues = new Set();
  let first = null;
  const time = /(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/;
  for (const piece of pieces) {
    const blocks = piece.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
    if (!blocks[0].startsWith('WEBVTT')) throw unsupported();
    const offset = mapOffset(blocks[0]);
    first ??= offset;
    for (const block of blocks.slice(1)) {
      const lines = block.replace(/\n+$/, '').split('\n');
      if (/^(STYLE|REGION)\b/.test(lines[0])) { styles.add(lines.join('\n')); continue; }
      const at = lines.findIndex((l) => TIMING.test(l));
      if (at < 0 || at > 1) continue;
      const [from, arrow, to, ...settings] = lines[at].split(/\s+/);
      const move = (t) => stamp(Math.max(0, toMs(...time.exec(t).slice(1)) + offset - first - shiftMs));
      lines[at] = [move(from), arrow, move(to), ...settings].join(' ');
      cues.add(lines.join('\n'));
    }
  }
  return ['WEBVTT', ...styles, ...cues].join('\n\n') + '\n';
}

// ---- TTML ------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? all;
  return String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : +name.slice(1));
});

/** A TTML time expression in ms, or null. */
function ttmlTime(value, frameRate, tickRate) {
  if (!value) return null;
  const clock = /^(\d+):(\d{2}):(\d{2})(\.\d+)?(?::(\d+))?$/.exec(value);
  if (clock) {
    const [, h, m, s, fraction, frames] = clock;
    return Math.round(toMs(h, m, s, 0) + (fraction ? +fraction * 1000 : (+(frames || 0) / frameRate) * 1000));
  }
  const offset = /^(\d+(?:\.\d+)?)(h|ms|m|s|f|t)$/.exec(value);
  if (!offset) return null;
  const unit = { h: 3600000, m: 60000, s: 1000, ms: 1, f: 1000 / frameRate, t: 1000 / tickRate }[offset[2]];
  return Math.round(+offset[1] * unit);
}

function ttmlCues(xml) {
  const root = /<(?:[\w-]+:)?tt\b[^>]*>/.exec(xml)?.[0];
  if (!root) throw unsupported();
  const rate = (name, fallback) => +(new RegExp(`\\b(?:\\w+:)?${name}="(\\d+)"`).exec(root)?.[1] || fallback);
  const frameRate = rate('frameRate', 30);
  const tickRate = rate('tickRate', 1);
  const cues = [];
  for (const [, attrs, inner] of xml.matchAll(/<(?:[\w-]+:)?p\b([^>]*?)(?<!\/)>([\s\S]*?)<\/(?:[\w-]+:)?p>/g)) {
    const attr = (name) => ttmlTime(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1], frameRate, tickRate);
    const start = attr('begin');
    const end = attr('end') ?? (attr('dur') == null ? null : start + attr('dur'));
    const text = inner.replace(/\s+/g, ' ')
      .split(/<(?:[\w-]+:)?br\b[^>]*>/)
      .map((line) => decode(line.replace(/<[^>]*>/g, '')).trim().replace(/&/g, '&amp;').replace(/</g, '&lt;'))
      .filter(Boolean).join('\n');
    if (start != null && end > start && text) cues.push({ start, end, text });
  }
  return cues;
}

// ---- MP4 -------------------------------------------------------------------

/** The boxes in bytes[from, to): {type, start, body, end}. */
function boxes(view, from = 0, to = view.byteLength) {
  const out = [];
  for (let at = from; at + 8 <= to;) {
    let size = view.getUint32(at);
    let head = 8;
    if (size === 1) { size = Number(view.getBigUint64(at + 8)); head = 16; }
    else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(at + i)));
    out.push({ type, start: at, body: at + head, end: at + size });
    at += size;
  }
  return out;
}

const childrenOf = (view, box, type) => (box ? boxes(view, box.body, box.end) : []).filter((b) => b.type === type);
const path = (view, box, ...types) => types.reduce((b, t) => childrenOf(view, b, t)[0], box);

/** Timescale, codec and sample defaults from an init's `moov`. */
function readInit(view, moov, state) {
  const mdia = path(view, moov, 'trak', 'mdia');
  const mdhd = path(view, mdia, 'mdhd');
  if (mdhd) state.timescale = view.getUint32(mdhd.body + (view.getUint8(mdhd.body) === 1 ? 20 : 12));
  const stsd = path(view, mdia, 'minf', 'stbl', 'stsd');
  if (stsd) state.codec = boxes(view, stsd.body + 8, stsd.end)[0]?.type;
  const trex = path(view, moov, 'mvex', 'trex');
  if (trex) Object.assign(state, { duration: view.getUint32(trex.body + 12), size: view.getUint32(trex.body + 16) });
}

/** Each sample of a fragment: {time, duration (timescale units), from, to}. */
function samplesOf(view, moof, state) {
  const out = [];
  for (const traf of childrenOf(view, moof, 'traf')) {
    const tfhd = path(view, traf, 'tfhd');
    const tfdt = path(view, traf, 'tfdt');
    if (!tfhd) continue;
    let flags = view.getUint32(tfhd.body) & 0xffffff;
    let at = tfhd.body + 8;
    let base = moof.start;
    let { duration, size } = state;
    if (flags & 0x1) { base = Number(view.getBigUint64(at)); at += 8; }
    if (flags & 0x2) at += 4;
    if (flags & 0x8) { duration = view.getUint32(at); at += 4; }
    if (flags & 0x10) size = view.getUint32(at);
    let time = 0;
    if (tfdt) time = view.getUint8(tfdt.body) === 1 ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4);
    let data = base;
    for (const trun of childrenOf(view, traf, 'trun')) {
      flags = view.getUint32(trun.body) & 0xffffff;
      const count = view.getUint32(trun.body + 4);
      at = trun.body + 8;
      if (flags & 0x1) { data = base + view.getInt32(at); at += 4; }
      if (flags & 0x4) at += 4;
      const read = (bit, fallback) => {
        if (!(flags & bit)) return fallback;
        at += 4;
        return view.getUint32(at - 4);
      };
      for (let i = 0; i < count && at <= trun.end; i++) {
        const d = read(0x100, duration);
        const s = read(0x200, size);
        read(0x400);
        read(0x800);
        if (data + s > view.byteLength) throw new Error('The subtitle file is cut short.');
        out.push({ time, duration: d, from: data, to: data + s });
        time += d;
        data += s;
      }
    }
  }
  return out;
}

/** Adds an MP4 piece's cues to `cues`, which spans all pieces. */
function mp4Cues(bytes, state, cues) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const box of boxes(view)) {
    if (box.type === 'moov') readInit(view, box, state);
    if (box.type !== 'moof') continue;
    for (const sample of samplesOf(view, box, state)) {
      if (state.codec === 'stpp') {
        // A TTML document's times are already on the track's timeline.
        if (sample.to > sample.from) cues.push(...ttmlCues(utf8(bytes.subarray(sample.from, sample.to))));
        continue;
      }
      if (state.codec !== 'wvtt') throw unsupported();
      const start = Math.round((sample.time / state.timescale) * 1000);
      const end = Math.round(((sample.time + sample.duration) / state.timescale) * 1000);
      for (const cue of boxes(view, sample.from, sample.to).filter((b) => b.type === 'vttc')) {
        const read = (type) => {
          const b = childrenOf(view, cue, type)[0];
          return b ? utf8(bytes.subarray(b.body, b.end)) : '';
        };
        const next = { start, end, settings: read('sttg'), text: read('payl').replace(/\r\n?/g, '\n').replace(/\n+$/, '') };
        // A cue spanning samples or fragments repeats: stretch the earlier one.
        const same = cues.find((c) => c.end === next.start && c.text === next.text && c.settings === next.settings);
        if (same) same.end = next.end;
        else if (next.text) cues.push(next);
      }
    }
  }
}

// ---- all of them -----------------------------------------------------------

const isMp4 = (b) => b.length > 8 && /^(ftyp|styp|moov|moof|sidx|emsg|prft)$/.test(String.fromCharCode(...b.subarray(4, 8)));

/**
 * @param {Uint8Array[]} pieces  in order, any init first
 * @param {number} [shiftSeconds]  where the manifest says the timeline starts
 */
export function toVtt(pieces, shiftSeconds = 0) {
  const state = { timescale: 1000, codec: null, duration: 0, size: 0 };
  const packed = [];
  const documents = [];
  for (const bytes of pieces) {
    if (isMp4(bytes)) { mp4Cues(bytes, state, packed); continue; }
    const text = utf8(bytes);
    if (/^\uFEFF?WEBVTT/.test(text)) documents.push(text);
    else documents.push(asVtt(ttmlCues(text)));
  }
  if (packed.length) documents.push(asVtt(packed));
  if (!documents.length) throw new Error('The subtitle file has no text.');
  return mergeVtt(documents, Math.round(shiftSeconds * 1000));
}
