/**
 * dash-probe.js — fetch + read an MPEG-DASH manifest from the service worker,
 * so DASH cards know their qualities, length and locked state.
 */

import { parseMpd } from '../offscreen/mpd-parser.js';

/** Bigger answers are not manifests worth reading (and would stall the worker). */
const MAX_MPD_CHARS = 10 * 1024 * 1024;

/**
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object>} DashInfo — `{ok:false}` on any failure; never throws.
 *   `{ok, kind:'dash', duration, live, encrypted, video, audio, hosts}`
 */
export async function probeDash(url, fetchImpl = fetch) {
  try {
    const resp = await fetchImpl(url, { credentials: 'omit' });
    if (!resp.ok) return { ok: false };
    const text = await resp.text();
    if (text.length > MAX_MPD_CHARS || !/<([\w.-]+:)?MPD[\s>]/.test(text)) return { ok: false };
    const { live, encrypted, duration, video, audio, hosts } = parseMpd(text, url);
    return { ok: true, kind: 'dash', duration, live, encrypted, video, audio, hosts };
  } catch {
    return { ok: false };
  }
}
