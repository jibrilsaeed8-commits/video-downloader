/**
 * mpd-pieces.js — the addresses a player fetches for a DASH manifest, so the
 * service worker's sniffer can tell a DASH piece from a whole video file.
 */

import { kids } from './xml-lite.js';
import { resolve, baseOf, mpdRoot, representations, segmentNodes, inherited, fillTemplate } from './mpd-manifest.js';
import { listSegments } from './mpd-segments.js';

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
