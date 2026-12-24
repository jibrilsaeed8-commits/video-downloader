/**
 * job-request.js — pure readers for the service worker's job messages: what an
 * MP3 request asks for, how a recording's source and part limits are read, and
 * the names job files get. No chrome.* here, so node tests import it.
 */

/** `{kbps, title}` when the request asks for an MP3, else null. */
export function mp3Request(message) {
  const kbps = Number(message.mp3Kbps);
  if (![320, 192, 128].includes(kbps)) return null;
  return { kbps, title: typeof message.title === 'string' ? message.title : '' };
}

/** ffmpeg arguments that encode the input's first audio track to MP3. */
export function mp3Args(mp3) {
  const args = ['-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', mp3.kbps + 'k'];
  if (mp3.title) args.push('-metadata', 'title=' + mp3.title);
  return args;
}

/** Part limits from the service worker (lowered only by the e2e tests), else the defaults. */
export function partLimits(l) {
  if (!l || typeof l !== 'object') return undefined;
  const seconds = Number(l.seconds);
  const bytes = Number(l.bytes);
  if (!(seconds > 0) && !(bytes > 0)) return undefined;
  return { seconds: seconds > 0 ? seconds : Infinity, bytes: bytes > 0 ? bytes : Infinity };
}

/**
 * What a rec.start message records: `{dash: false, video, audio}` (HLS
 * playlist URLs) or `{dash: true, url, video, audio}` (the manifest and its
 * quality keys). An MP3 recording takes one track only. Null when malformed.
 */
export function recordingSource(message) {
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const one = Boolean(mp3Request(message));
  if (str(message.dashUrl)) {
    const v = str(message.dashVideo);
    const a = str(message.dashAudio);
    if (!v && !a) return null;
    return { dash: true, url: message.dashUrl, video: v || a, audio: v && !one ? a : null };
  }
  if (!str(message.videoUrl)) return null;
  return { dash: false, video: message.videoUrl, audio: one ? null : str(message.audioUrl) };
}

/**
 * A short name for a job's files in ffmpeg's virtual FS: `prefix` plus the
 * first eight letters and digits of the request id. Prefixes in use: `f`
 * (file to MP3), `j` (stream job), `r` (live part).
 */
export function jobTag(prefix, requestId) {
  return prefix + requestId.replace(/[^a-z0-9]/gi, '').slice(0, 8);
}
