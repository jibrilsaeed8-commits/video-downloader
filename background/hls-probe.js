/**
 * hls-probe.js — fetch + parse an HLS playlist from the service worker, so
 * cards know their variants, duration and locked state without the popup.
 */

import { parseM3U8 } from '../offscreen/m3u8-parser.js';

/** A probe gives up on a server that doesn't answer in this long. */
export const PROBE_TIMEOUT_MS = 20000;

async function fetchText(url, fetchImpl, timeoutMs) {
  const resp = await fetchImpl(url, { credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.text();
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
 *   media:  {ok, kind:'media', duration, encrypted, live, segments}
 */
export async function probeHls(url, fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const parsed = parseM3U8(await fetchText(url, fetchImpl, timeoutMs), url);
    if (parsed.kind === 'media') {
      return { ok: true, kind: 'media', ...mediaFacts(parsed) };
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
