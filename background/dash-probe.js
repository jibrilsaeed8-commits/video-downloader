/**
 * dash-probe.js — fetch + read an MPEG-DASH manifest from the service worker,
 * so DASH cards know their qualities, length and locked state.
 */

import { parseMpd } from '../offscreen/mpd-parser.js';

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
    const { live, encrypted, duration, video, audio, hosts } = parseMpd(await resp.text(), url);
    return { ok: true, kind: 'dash', duration, live, encrypted, video, audio, hosts };
  } catch {
    return { ok: false };
  }
}
