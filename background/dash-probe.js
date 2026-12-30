/**
 * dash-probe.js — fetch + read an MPEG-DASH manifest from the service worker,
 * so DASH cards know their qualities, length and locked state.
 */

import { parseMpd, dashPieces } from '../offscreen/mpd-parser.js';
import { PROBE_TIMEOUT_MS } from './hls-probe.js';

/** Bigger answers are not manifests worth reading (and would stall the worker). */
const MAX_MPD_CHARS = 10 * 1024 * 1024;

/**
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object>} DashInfo — `{ok:false}` on any failure; never throws.
 *   `{ok, kind:'dash', duration, live, encrypted, video, audio, hosts, pieces}`;
 *   `pieces` (see dashPieces) lets the sniffer drop this stream's pieces.
 */
export async function probeDash(url, fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const resp = await fetchImpl(url, { credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) return { ok: false };
    const text = await resp.text();
    if (text.length > MAX_MPD_CHARS || !/<([\w.-]+:)?MPD[\s>]/.test(text)) return { ok: false };
    const { live, encrypted, duration, video, audio, subtitles, hosts } = parseMpd(text, url);
    return { ok: true, kind: 'dash', duration, live, encrypted, video, audio, subtitles, hosts, pieces: dashPieces(text, url) };
  } catch {
    return { ok: false };
  }
}
