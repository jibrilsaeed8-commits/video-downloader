/**
 * private-address.js — pure: the guard that keeps a public page from pointing
 * the extension at the local network. No chrome.* APIs here.
 */

/** True for an address on this machine or the local network. */
function isPrivateAddress(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    if (v6 === '::1' || v6 === '::' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)) return true;
    const mapped = /^::ffff:(.+)$/.exec(v6);
    if (!mapped) return false;
    host = mapped[1];
    // The URL parser writes a mapped IPv4 address as two hex groups.
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (hex) host = [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join('.');
  }
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * True when a capture points at the local network but its page isn't on it.
 * Any page can name any address in a <video src> or a forged hook message, and
 * the extension's requests get past CORS and Private Network Access, so such a
 * capture is dropped. A page unknown is taken as public.
 * @param {{url: string, pageUrl?: string|null}} entry
 */
export function reachesPrivate(entry) {
  return isPrivateAddress(entry.url) && !(entry.pageUrl && isPrivateAddress(entry.pageUrl));
}
