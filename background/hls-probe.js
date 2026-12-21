/**
 * hls-probe.js — fetch + parse an HLS playlist from the service worker, so
 * cards know their variants, duration and locked state without the popup.
 */

import { parseM3U8 } from '../offscreen/m3u8-parser.js';
import { movieInfo } from '../offscreen/mov-head.js';

/** A probe gives up on a server that doesn't answer in this long. */
export const PROBE_TIMEOUT_MS = 20_000;
/** An init segment with no byte range is read from its start, this far. */
const INIT_PROBE_BYTES = 64 * 1024;
/** Never read more of an init than this, even if the server ignores Range. */
const INIT_MAX_BYTES = 1024 * 1024;

async function fetchText(url, fetchImpl, timeoutMs) {
  const resp = await fetchImpl(url, { credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.text();
}

/** Up to `max` bytes of a response body; the rest is not downloaded. */
async function readCapped(resp, max) {
  const reader = resp.body.getReader();
  const chunks = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
  }
  reader.cancel().catch(() => {});
  const out = new Uint8Array(Math.min(n, max));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return out;
}

/**
 * A one-quality fMP4 playlist names its init segment (EXT-X-MAP), which lists
 * the tracks and the video size: the card's quality, and whether it has sound.
 * With byte ranges on every piece the exact size is known too. Any failure
 * leaves these out.
 */
async function initFacts(parsed, fetchImpl, timeoutMs) {
  const facts = {};
  const init = parsed.segments.find((s) => s.init);
  const pieces = parsed.segments.filter((s) => !s.init);
  if (!parsed.live && pieces.length && pieces.every((s) => s.byteRange) && (!init || init.byteRange)) {
    facts.bytes = pieces.reduce((n, s) => n + s.byteRange.length, init ? init.byteRange.length : 0);
  }
  if (!init) return facts;
  try {
    const br = init.byteRange;
    const range = br ? `bytes=${br.offset}-${br.offset + br.length - 1}` : `bytes=0-${INIT_PROBE_BYTES - 1}`;
    const resp = await fetchImpl(init.url, { credentials: 'omit', headers: { Range: range }, signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) return facts;
    const bytes = await readCapped(resp, Math.min(br ? br.length : INIT_PROBE_BYTES, INIT_MAX_BYTES));
    const info = movieInfo(bytes);
    if (info) {
      if (info.width && info.height) { facts.width = info.width; facts.height = info.height; }
      facts.hasAudio = info.hasAudio;
    }
  } catch { /* no init facts */ }
  return facts;
}

function mediaFacts(parsed) {
  return {
    duration: parsed.totalDuration,
    encrypted: parsed.encrypted,
    live: parsed.live,
    segments: parsed.segments.filter((s) => !s.init).length,
  };
}

/**
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object>} HlsInfo — `{ok:false}` on any failure; never throws.
 *   master: {ok, kind:'master', variants, audioOnly, duration, encrypted, live, segments}
 *   media:  {ok, kind:'media', duration, encrypted, live, segments,
 *            width?, height?, hasAudio?, bytes?}  (the optional ones from an fMP4 init)
 */
export async function probeHls(url, fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const parsed = parseM3U8(await fetchText(url, fetchImpl, timeoutMs), url);
    if (parsed.kind === 'media') {
      const facts = mediaFacts(parsed);
      const extra = facts.encrypted ? {} : await initFacts(parsed, fetchImpl, timeoutMs);
      return { ok: true, kind: 'media', ...facts, ...extra };
    }
    const info = {
      ok: true,
      kind: 'master',
      variants: parsed.variants,
      audioOnly: parsed.audioOnly || [],
      duration: null,
      encrypted: false,
      live: false,
      segments: 0,
    };
    // Variants of one master share duration/encryption/liveness: read the first.
    if (parsed.variants.length) {
      const first = parseM3U8(await fetchText(parsed.variants[0].url, fetchImpl, timeoutMs), parsed.variants[0].url);
      if (first.kind === 'media') Object.assign(info, mediaFacts(first));
    }
    return info;
  } catch {
    return { ok: false };
  }
}
