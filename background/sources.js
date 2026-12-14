/**
 * sources.js — pure: turn a tab's raw captures into the cards the popup
 * shows ("sources"), each with its dropdown options.
 * No chrome.* APIs here; the service worker supplies everything via ctx.
 */

import { isNonMediaType } from './file-check.js';
import { dedupKey } from './media-utils.js';
import { sanitizeFilename, extLabel } from './filename-core.js';

const JUNK_MIN_SECONDS = 20;
const JUNK_MIN_BYTES = 500 * 1024;
const MAIN_MATCH_SECONDS = 2;

const LOCK_HINTS = {
  ciphered: 'YouTube encrypts these streams. Command-line tools such as yt-dlp can still download them.',
  'encrypted-hls': 'This stream is encrypted and this extension can\'t decrypt it.',
  'live-none': 'This live stream has no quality this extension can record.',
  drm: 'This stream is protected (DRM) and can\'t be downloaded.',
};

const EXT_BY_CONTAINER = {
  MP4: '.mp4', WEBM: '.webm', MOV: '.mov', MKV: '.mkv', TS: '.ts', M4A: '.m4a', VID: '.mp4',
};
const MEDIA_EXT = /\.(mp4|webm|mov|mkv|ts|m4a|m4v|mp3|aac|m3u8|mpd)$/i;

/** FNV-1a 32-bit → 8 hex chars. Stable ids for sources/options. */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

/** Strip notification counters and site suffixes from a page/video title. */
export function cleanTitle(s) {
  const t = String(s == null ? '' : s)
    .replace(/^\s*\(\d+\)\s*/, '')
    .replace(/\s*\bhttps?:\/\/\S+/gi, '') // links (t.co…) say nothing and eat the name length
    .replace(/\s+(-\s+YouTube|\|\s+Vimeo|on\s+Vimeo|\/\s+(X|Twitter))\s*$/i, '')
    .trim();
  // X / Twitter: 'Name on X: "post text"' → 'Name - post text'
  const post = /^(.+?) on (?:X|Twitter): ["“]([\s\S]*?)["”]?$/.exec(t);
  return post ? (post[1].trim() + ' - ' + post[2].trim()).trim() : t;
}

function lockOf(reason) {
  return { reason, hint: LOCK_HINTS[reason] };
}

function sizeOf(o) {
  return o && typeof o.sizeBytes === 'number' ? o.sizeBytes : null;
}

function estimate(bitsPerSec, duration) {
  if (!bitsPerSec || !duration) return null;
  return Math.round(bitsPerSec * duration / 8);
}

/** Order options: av, video, audio (MP3 first); tallest first, then highest bitrate. */
function orderOptions(opts) {
  const g = { av: 0, video: 1, audio: 2 };
  // MP3s of the main audio first; MP3s of named tracks (dubbed languages) last, in track order.
  const rank = (o) => (o.mp3Kbps ? (o.name ? 2 : 0) : 1);
  return opts.sort((a, b) =>
    (g[a.group] - g[b.group]) ||
    (a.group === 'audio' ? rank(a) - rank(b) : 0) ||
    ((b.height || 0) - (a.height || 0)) ||
    ((b.fps || 0) - (a.fps || 0)) ||
    (a.group === 'audio' && a.name && a.mp3Kbps ? 0 : (b.bitrateKbps || 0) - (a.bitrateKbps || 0)));
}

/**
 * Preselected option id. Prefers formats with sound (`av`); falls back to
 * silent `video`, then `audio` (the MP3 at `audioQuality` when there is one).
 * Quality: largest height ≤ preferred, else smallest above; 'highest' = largest.
 * @returns {string|null}
 */
export function pickDefault(options, quality, audioQuality) {
  if (!options || options.length === 0) return null;
  let pool = options.filter((o) => o.group === 'av');
  if (!pool.length) pool = options.filter((o) => o.group === 'video');
  if (!pool.length) {
    const audio = options.filter((o) => o.group === 'audio');
    if (!audio.length) return options[0].id;
    const preferred = audio.find((o) => o.mp3Kbps && String(o.mp3Kbps) === String(audioQuality));
    if (preferred) return preferred.id;
    return audio.reduce((a, b) => ((b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a)).id;
  }
  const withH = pool.filter((o) => o.height);
  if (!withH.length) return pool[0].id;
  if (quality === 'highest') return withH.reduce((a, b) => (b.height > a.height ? b : a)).id;
  const target = parseInt(quality, 10) || 1080;
  const below = withH.filter((o) => o.height <= target);
  if (below.length) return below.reduce((a, b) => (b.height > a.height ? b : a)).id;
  return withH.reduce((a, b) => (b.height < a.height ? b : a)).id;
}

function matchesMain(source, mainVideo) {
  if (!mainVideo) return false;
  if (mainVideo.src && source.options.some((o) => o.url === mainVideo.src)) return true;
  if (mainVideo.src && source.urls && source.urls.includes(mainVideo.src)) return true;
  return typeof mainVideo.duration === 'number' && typeof source.duration === 'number' &&
    Math.abs(mainVideo.duration - source.duration) <= MAIN_MATCH_SECONDS;
}

/**
 * What to grab a preview frame from, for a card with no site thumbnail:
 * a file's own URL, an HLS stream's smallest video variant, or a DASH
 * manifest's smallest video quality (`key`). `captureUrl` is the capture the
 * frame is stored on. Null when there's nothing to grab.
 * @returns {{kind: 'file'|'hls'|'dash', url: string, key?: string, captureUrl: string}|null}
 */
export function frameTarget(source) {
  if (!source || source.locked || !source.urls || !source.urls.length) return null;
  const video = source.options.filter((o) => (o.group === 'av' || o.group === 'video') && !o.mp3Kbps);
  if (!video.length) return null;
  const smallest = video.reduce((a, b) => ((b.height || Infinity) < (a.height || Infinity) ? b : a));
  if (smallest.hlsVariantUrl) return { kind: 'hls', url: smallest.hlsVariantUrl, captureUrl: source.urls[0] };
  if (smallest.dashUrl && smallest.dashVideo) {
    return { kind: 'dash', url: smallest.dashUrl, key: smallest.dashVideo, captureUrl: source.urls[0] };
  }
  if (smallest.url) return { kind: 'file', url: smallest.url, captureUrl: source.urls[0] };
  return null;
}

/** True when a source looks like an ad/preview/tracking clip. */
export function isJunk(source, mainVideo) {
  if (source.kind === 'fmt' || source.locked || source.live) return false;
  if (matchesMain(source, mainVideo)) return false;
  if (source.probeFailed) return true;
  if (typeof source.duration === 'number' && source.duration < JUNK_MIN_SECONDS) return true;
  const def = source.options.find((o) => o.id === source.defaultOption) || source.options[0];
  const size = sizeOf(def);
  return size != null && size < JUNK_MIN_BYTES;
}

/** Sort cards: 'smart' | 'newest' | 'oldest'. Returns a new array. */
export function sortSources(sources, mode, mainVideo) {
  const list = sources.slice();
  if (mode === 'newest') return list.sort((a, b) => b.foundAt - a.foundAt);
  if (mode === 'oldest') return list.sort((a, b) => a.foundAt - b.foundAt);
  const md = mainVideo && typeof mainVideo.duration === 'number' ? mainVideo.duration : null;
  const dist = (s) => (md != null && typeof s.duration === 'number' ? Math.abs(s.duration - md) : Infinity);
  const size = (s) => sizeOf(s.options.find((o) => o.id === s.defaultOption)) || 0;
  return list.sort((a, b) =>
    ((b.kind === 'fmt') - (a.kind === 'fmt')) ||
    (dist(a) - dist(b)) ||
    (size(b) - size(a)) ||
    (b.foundAt - a.foundAt));
}

/** Download filename for a card + option. Rename wins; extension added once. */
export function effectiveFilename(source, option, mode) {
  const custom = source.customName && source.customName.trim();
  let base = custom || source.title || 'video';
  let ext;
  if (option && option.container === 'MP3') ext = '.mp3';
  else if (mode === 'audio') {
    // HLS audio is remuxed to .m4a; a direct audio file keeps its container.
    const c = source.kind !== 'hls' && option && option.container;
    ext = c === 'WEBM' ? '.webm' : c === 'MKV' && source.kind === 'dash' ? '.mka' : '.m4a';
  }
  else if (source.kind === 'hls') ext = '.mp4';
  else ext = EXT_BY_CONTAINER[(option && option.container) || 'MP4'] || '.mp4';
  base = base.replace(MEDIA_EXT, '');
  return sanitizeFilename(base) + ext;
}

// ---------------------------------------------------------------------------

function fmtOption(c) {
  const sizeBytes = c.contentLength || estimate(c.bitrateKbps ? c.bitrateKbps * 1000 : 0, c.duration);
  return {
    id: hash('o:' + c.url),
    group: c.group || 'av',
    container: c.container || extLabel(c),
    width: c.width || null,
    height: c.height || null,
    bitrateKbps: c.bitrateKbps || null,
    sizeBytes: sizeBytes || null,
    sizeIsEstimate: !c.contentLength && !!sizeBytes,
    url: c.url,
  };
}

/** CODECS that name a video codec. */
const VIDEO_CODEC = /avc|hvc|hev|vp0|vp8|vp9|av01|mp4v/i;
/** MP3 bitrates offered for every source with sound, best first. */
export const MP3_KBPS = [320, 192, 128];
/** Bitrate of the one MP3 row each other named audio track (a dubbed language) gets. */
const TRACK_MP3_KBPS = 192;
/** Height MP3 conversion prefers when it has to take the audio out of a video stream. */
const MP3_SOURCE_MIN_HEIGHT = 360;

function hlsOptions(info) {
  if (info.kind === 'master') {
    const opts = info.variants.map((v) => {
      // A variant with only audio codecs (no resolution) is an audio stream.
      const audioVariant = !v.height && v.codecs && !VIDEO_CODEC.test(v.codecs);
      return {
        id: hash('o:' + v.url),
        group: audioVariant ? 'audio' : v.hasAudio ? 'av' : 'video',
        container: audioVariant ? 'M4A' : 'MP4',
        width: v.width || null,
        height: v.height || null,
        fps: v.frameRate ? Math.round(v.frameRate) : null,
        codecs: v.codecs || null,
        bitrateKbps: v.bandwidth ? Math.round(v.bandwidth / 1000) : null,
        sizeBytes: estimate(v.bandwidth, info.duration),
        sizeIsEstimate: true,
        hlsVariantUrl: v.url,
        hlsAudioUrl: v.audioUrl || null,
      };
    });
    // Renditions with the same name (YouTube: two "Default" groups) show once:
    // the one the best variant plays with.
    const best = info.variants.reduce((a, b) => (!a || (b.bandwidth || 0) > (a.bandwidth || 0) ? b : a), null);
    const renditions = (info.audioOnly || []).slice()
      .sort((a, b) => (b.url === (best && best.audioUrl)) - (a.url === (best && best.audioUrl)));
    const names = new Set();
    for (const a of renditions) {
      const name = a.name || null;
      if (name && names.has(name)) continue;
      if (name) names.add(name);
      opts.push({
        id: hash('o:' + a.url), group: 'audio', container: 'M4A', name,
        width: null, height: null, bitrateKbps: null, sizeBytes: null, sizeIsEstimate: false,
        hlsVariantUrl: a.url, hlsAudioUrl: null,
      });
    }
    return opts;
  }
  return [];
}

// --- DASH -------------------------------------------------------------------

const MP4_VIDEO = /^(avc1|avc3|hvc1|hev1|av01|vp09)/i;
const MP4_AUDIO = /^(mp4a|ac-3|ec-3)/i;
const WEBM_VIDEO = /^(vp8|vp9|vp09|av01)/i;
const WEBM_AUDIO = /^(opus|vorbis)/i;
const AUDIO_IN_CODECS = /(^|,)\s*(mp4a|ac-3|ec-3|opus|vorbis)/i;

/** 'mp4' / 'webm' when the representation can go into that container, else null. */
function dashFamily(rep, type) {
  const codec = (rep.codecs || '').split(',')[0].trim();
  const [mp4, webm] = type === 'video' ? [MP4_VIDEO, WEBM_VIDEO] : [MP4_AUDIO, WEBM_AUDIO];
  if (rep.family === 'mp4' && (!codec || mp4.test(codec))) return 'mp4';
  if (rep.family === 'webm' && (!codec || webm.test(codec))) return 'webm';
  return null;
}

/** MP4 / M4A when every track is MP4-family, WEBM when all are WebM, else MKV. */
function dashContainer(videoFamily, audioFamily) {
  if (!videoFamily) return audioFamily === 'webm' ? 'WEBM' : 'M4A';
  if (!audioFamily || audioFamily === videoFamily) return videoFamily === 'webm' ? 'WEBM' : 'MP4';
  return 'MKV';
}

/**
 * The audio set video rows play with: Role main, else the browser's language,
 * else the first set in the manifest.
 */
function defaultAudioSet(sets, language) {
  const lang = String(language || '').split('-')[0].toLowerCase();
  const primary = (r) => String(r.lang || '').split('-')[0].toLowerCase();
  return sets.find((set) => set.some((r) => r.role === 'main'))
    || (lang && sets.find((set) => set.some((r) => primary(r) === lang)))
    || sets[0] || null;
}

/** Best usable audio of a set: same container family first, AAC first, then bitrate. */
function pickDashAudio(set, family) {
  const usable = set.filter((r) => dashFamily(r, 'audio'));
  const same = usable.filter((r) => dashFamily(r, 'audio') === family);
  const pool = same.length ? same : usable;
  const aac = (r) => /^mp4a/i.test(r.codecs || '');
  return pool.slice().sort((a, b) => (aac(b) - aac(a)) || ((b.bandwidth || 0) - (a.bandwidth || 0)))[0] || null;
}

function dashOptions(url, info, language) {
  const sets = [];
  for (const r of info.audio) {
    const set = sets.find((x) => x[0].setIndex === r.setIndex);
    if (set) set.push(r); else sets.push([r]);
  }
  const mainSet = defaultAudioSet(sets, language);
  const option = (o, video, audio) => ({
    id: hash('o:dash:' + url + '|' + (video ? video.key : '') + '|' + (audio ? audio.key : '')),
    width: null, height: null, fps: null, codecs: null,
    ...o,
    bitrateKbps: Math.round(((video && video.bandwidth) || 0) / 1000 + ((audio && audio.bandwidth) || 0) / 1000) || null,
    sizeBytes: estimate(((video && video.bandwidth) || 0) + ((audio && audio.bandwidth) || 0), info.duration),
    sizeIsEstimate: true,
    dashUrl: url, dashVideo: video ? video.key : null, dashAudio: audio ? audio.key : null,
  });
  const opts = [];
  for (const v of info.video) {
    const vf = dashFamily(v, 'video');
    if (!vf) continue;
    const muxed = AUDIO_IN_CODECS.test(v.codecs || '');
    const a = !muxed && mainSet ? pickDashAudio(mainSet, vf) : null;
    opts.push(option({
      group: a || muxed ? 'av' : 'video',
      container: dashContainer(vf, a && dashFamily(a, 'audio')),
      width: v.width, height: v.height, fps: v.frameRate ? Math.round(v.frameRate) : null, codecs: v.codecs,
    }, v, a));
  }
  for (const set of sets) {
    const a = pickDashAudio(set, 'mp4');
    if (!a) continue;
    // ffmpeg's .m4a muxer refuses E-AC-3: that audio alone goes into Matroska.
    const eac3 = /^ec-3/i.test(a.codecs || '');
    opts.push(option({
      group: 'audio', container: eac3 ? 'MKV' : dashContainer(null, dashFamily(a, 'audio')),
      name: a.label || a.lang || null, codecs: a.codecs,
    }, null, a));
  }
  return opts;
}

/** H.264 plays everywhere; VP9/AV1 in MP4 doesn't. */
function preferVariant(a, b) {
  const avc = (o) => (o.codecs ? /avc/i.test(o.codecs) : true);
  if (avc(a) !== avc(b)) return avc(a) ? a : b;
  return (b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a;
}

/** One row per quality: options of one group, container, height and fps collapse into the best one. */
function collapseSameQuality(options) {
  const kept = new Map();
  const out = [];
  for (const o of options) {
    if (!o.height || o.group === 'audio') { out.push(o); continue; }
    const key = [o.group, o.container, o.height, o.fps || 0].join('|');
    const prev = kept.get(key);
    if (!prev) { kept.set(key, o); out.push(o); continue; }
    const win = preferVariant(prev, o);
    if (win !== prev) { out[out.indexOf(prev)] = win; kept.set(key, win); }
  }
  return out;
}

/**
 * The format MP3s are made from: the best audio-only format (for HLS, the
 * audio the best variant plays with), else a small stream with sound.
 * Null when there is no sound, or the source is an MP3 already.
 */
function mp3Base(source) {
  const opts = source.options;
  if (opts.some((o) => o.container === 'MP3')) return null;
  const audio = opts.filter((o) => o.group === 'audio');
  const dashAv = opts.filter((o) => o.group === 'av' && o.dashAudio)
    .reduce((a, b) => (!a || (b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a), null);
  if (dashAv) return audio.find((o) => o.dashAudio === dashAv.dashAudio) || dashAv; // the default audio
  if (audio.length) {
    const top = opts.filter((o) => o.group === 'av' && o.hlsAudioUrl)
      .reduce((a, b) => (!a || (b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a), null);
    const used = top && audio.find((o) => o.hlsVariantUrl === top.hlsAudioUrl);
    return used || audio.reduce((a, b) => ((b.bitrateKbps || 0) > (a.bitrateKbps || 0) ? b : a));
  }
  const av = opts.filter((o) => o.group === 'av');
  if (!av.length) return null;
  const tall = av.filter((o) => o.height && o.height >= MP3_SOURCE_MIN_HEIGHT);
  if (tall.length) return tall.reduce((a, b) => (b.height < a.height || (b.height === a.height && (b.bitrateKbps || 0) < (a.bitrateKbps || 0)) ? b : a));
  return av.reduce((a, b) => ((b.height || 0) > (a.height || 0) ? b : a));
}

function mp3Options(source) {
  const base = mp3Base(source);
  if (!base) return [];
  if (base.dashUrl) {
    // From the audio track; a stream whose video carries the sound uses that.
    const dashAudio = base.dashAudio || null;
    const dashVideo = dashAudio ? null : base.dashVideo;
    const from = base.dashUrl + '|' + (dashAudio || dashVideo);
    return MP3_KBPS.map((k) => ({
      id: hash('o:mp3:' + k + ':' + from),
      group: 'audio', container: 'MP3', mp3Kbps: k,
      width: null, height: null, bitrateKbps: k,
      sizeBytes: estimate(k * 1000, source.duration),
      sizeIsEstimate: true,
      url: null, hlsVariantUrl: null, hlsAudioUrl: null,
      dashUrl: base.dashUrl, dashVideo, dashAudio,
    }));
  }
  const from = base.hlsVariantUrl || base.url;
  const main = MP3_KBPS.map((k) => ({
    id: hash('o:mp3:' + k + ':' + from),
    group: 'audio', container: 'MP3', mp3Kbps: k,
    width: null, height: null, bitrateKbps: k,
    sizeBytes: estimate(k * 1000, source.duration),
    sizeIsEstimate: true,
    url: base.hlsVariantUrl ? null : base.url,
    hlsVariantUrl: base.hlsVariantUrl || null,
    hlsAudioUrl: null,
  }));
  // Other named HLS audio tracks (YouTube's dubbed languages): one MP3 row each.
  const tracks = source.options.filter((o) => o.group === 'audio' && o.hlsVariantUrl && o.name
    && !o.mp3Kbps && o.hlsVariantUrl !== base.hlsVariantUrl);
  return main.concat(tracks.map((t) => ({
    id: hash('o:mp3:' + TRACK_MP3_KBPS + ':' + t.hlsVariantUrl),
    group: 'audio', container: 'MP3', mp3Kbps: TRACK_MP3_KBPS, name: t.name, mp3Of: t.id,
    width: null, height: null, bitrateKbps: TRACK_MP3_KBPS,
    sizeBytes: estimate(TRACK_MP3_KBPS * 1000, source.duration),
    sizeIsEstimate: true,
    url: null, hlsVariantUrl: t.hlsVariantUrl, hlsAudioUrl: null,
  })));
}

/** A live row: recorded, so no size (an estimate from the window would be tiny, and junk-filtered). */
const liveRow = (o) => ({ ...o, live: true, sizeBytes: null, sizeIsEstimate: false });

/**
 * A live stream is recorded, not downloaded: keep only its HLS and DASH
 * qualities (a YouTube live card's file formats aren't complete files), mark
 * them live, and drop the duration, which is only the playlist window.
 */
function makeLive(s) {
  s.duration = null;
  if (s.locked || s.probing || s.probeFailed) return;
  s.options = s.options.filter((o) => o.hlsVariantUrl || o.dashUrl).map(liveRow);
  if (!s.options.length) s.locked = lockOf('live-none');
}

function finish(source, settings) {
  if (!source.locked) {
    source.options = collapseSameQuality(source.options);
    const mp3 = source.live
      ? mp3Options(source).filter((o) => o.hlsVariantUrl || o.dashUrl).map(liveRow)
      : mp3Options(source);
    // A dubbed track is offered as its MP3 only: drop the M4A row it was made from.
    const replaced = new Set(mp3.map((o) => o.mp3Of).filter(Boolean));
    source.options = source.options.filter((o) => !replaced.has(o.id)).concat(mp3.map(({ mp3Of, ...o }) => o));
  }
  source.options = orderOptions(source.options);
  source.defaultOption = source.locked ? null : pickDefault(source.options, settings.quality, settings.audioQuality);
  const def = source.options.find((o) => o.id === source.defaultOption);
  source.noSound = !!def && def.group === 'video';
  return source;
}

/** HLS streams this close in length are taken to be the same video. */
const SAME_VIDEO_SECONDS = 1;

/**
 * Some sites publish one master playlist per quality (each with a single
 * variant). Fold probed, usable HLS cards of the same length into the first
 * one, so the video is one card with a quality list. Hint groups (streams only
 * named in page scripts) never become that card: they may only add their
 * qualities to a real one, and are then removed whether they matched or not.
 * Mutates `groups`.
 */
function mergeSameVideoHls(groups) {
  const usable = (s) => s.kind === 'hls' && !s.locked && !s.probing && !s.probeFailed
    && s.options.length > 0 && typeof s.duration === 'number';
  const sameLength = (s) => primaries.find((p) => Math.abs(p.duration - s.duration) <= SAME_VIDEO_SECONDS);
  const fold = (into, s) => {
    for (const o of s.options) {
      const i = into.options.findIndex((x) => x.id === o.id);
      if (i < 0) into.options.push(o);
      // Same playlist: a master's row knows its height, a bare media playlist's doesn't.
      else if (!into.options[i].height && o.height) into.options[i] = o;
    }
    for (const u of s.urls) if (!into.urls.includes(u)) into.urls.push(u);
    if (!into.thumbnail && s.thumbnail) into.thumbnail = s.thumbnail;
    into.foundAt = Math.min(into.foundAt, s.foundAt);
  };
  const primaries = [];
  for (const [key, s] of groups) {
    if (s._hint || !usable(s)) continue;
    const into = sameLength(s);
    if (!into) { primaries.push(s); continue; }
    fold(into, s);
    groups.delete(key);
  }
  for (const [key, s] of groups) {
    if (!s._hint) continue;
    const into = usable(s) && sameLength(s);
    if (into) fold(into, s);
    groups.delete(key);
  }
}

/** host + path of a URL, query left out. */
function pathOf(url) {
  try { const u = new URL(url); return u.host + u.pathname; } catch { return url; }
}

/**
 * Live streams (Twitch) re-fetch their master playlist with a new query, and
 * every fetch hands out freshly signed quality URLs, so neither the masters nor
 * the playlists the player loads match each other. Masters at the same address
 * (query left out) become one card: the first one's, so a rename or recording
 * stays on it, with the newest one's qualities, since older signed URLs expire.
 * A bare live playlist is dropped when a live master card is in the tab: it is
 * one of that master's qualities. Mutates `groups`.
 */
function mergeLiveHls(groups) {
  const usable = (s) => s.live && !s._hint && !s.locked && !s.probing && !s.probeFailed && s.options.length > 0;
  const byPath = new Map(); // address -> [[key, card], ...]
  let anyMaster = false;
  for (const [key, s] of groups) {
    if (!usable(s)) continue;
    if (s.kind === 'fmt') { anyMaster = true; continue; } // a site's own live card (YouTube)
    if (s.kind !== 'hls' || !s._master) continue;
    anyMaster = true;
    const path = pathOf(s.urls[0]);
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push([key, s]);
  }
  for (const list of byPath.values()) {
    if (list.length < 2) continue;
    const first = list.reduce((a, b) => (b[1].foundAt < a[1].foundAt ? b : a))[1];
    const newest = list.reduce((a, b) => (b[1]._lastAt > a[1]._lastAt ? b : a))[1];
    first.options = newest.options;
    for (const [key, s] of list) {
      if (s === first) continue;
      for (const u of s.urls) if (!first.urls.includes(u)) first.urls.push(u);
      if (!first.thumbnail && s.thumbnail) first.thumbnail = s.thumbnail;
      groups.delete(key);
    }
  }
  if (!anyMaster) return;
  for (const [key, s] of groups) if (s.kind === 'hls' && !s._master && usable(s)) groups.delete(key);
}

/**
 * @param {object[]} captures  raw MediaEntry captures for one tab
 * @param {object} ctx  { settings, hls: {url: HlsInfo|DashInfo}, mainVideo, renames,
 *                        hidden: Set, pageTitle, favicon, reveal, language }
 * @returns {{sources: object[], hiddenCount: number}}
 */
export function buildSources(captures, ctx) {
  const settings = ctx.settings;
  const hlsInfo = ctx.hls || {};
  const pageTitle = cleanTitle(ctx.pageTitle || '');
  const groups = new Map();

  const base = (key, kind, c) => {
    if (!groups.has(key)) {
      groups.set(key, {
        id: hash(key), kind, key,
        title: '', customName: null,
        thumbnail: null, frame: null, duration: null,
        site: hostOf(c.pageUrl || ''), favicon: ctx.favicon || null,
        options: [], defaultOption: null, locked: null, noSound: false,
        probing: false, probeFailed: false,
        foundAt: c.foundAt || 0, urls: [], live: false, _ciphered: 0, _hint: true,
      });
    }
    const s = groups.get(key);
    if (c.hint !== true) s._hint = false; // a hint group: every capture is a hint
    s.foundAt = Math.min(s.foundAt, c.foundAt || s.foundAt);
    s._lastAt = Math.max(s._lastAt || 0, c.foundAt || 0);
    if (!s.thumbnail && c.thumbnail) s.thumbnail = c.thumbnail;
    if (!s.frame && c.frame) s.frame = c.frame;
    if (s.duration == null && typeof c.duration === 'number') s.duration = c.duration;
    if (!s.title && c.title) s.title = cleanTitle(c.title);
    if (!s.urls.includes(c.url)) s.urls.push(c.url);
    return s;
  };

  // Variant URLs of every probed master: their media playlists fold in.
  // A hint master's variants fold away only other hints: a media playlist the
  // player really loaded keeps its own card.
  const variantUrls = new Set();
  const hintVariantUrls = new Set();
  for (const c of captures) {
    const info = c.kind === 'hls' && hlsInfo[c.url];
    if (info && info.ok && info.kind === 'master') {
      const into = c.hint === true ? hintVariantUrls : variantUrls;
      for (const v of info.variants) into.add(dedupKey(v.url));
      for (const a of info.audioOnly || []) into.add(dedupKey(a.url));
    }
  }

  for (const c of captures) {
    if (c.extractor) {
      const key = 'fmt:' + (c.source || hostOf(c.pageUrl)) + ':' + (c.videoId || c.pageUrl || '');
      const s = base(key, 'fmt', c);
      if (c.ciphered || c.kind === 'ciphered') { s._ciphered++; continue; }
      if (c.kind === 'hls') {
        const info = hlsInfo[c.url];
        if (!info || !info.ok) continue;
        if (info.encrypted) continue;
        if (info.live) s.live = true;
        s.options.push(...hlsOptions(info).map((o) => ({ ...o, id: hash('o:fmt-hls:' + (o.hlsVariantUrl || '')) })));
        continue;
      }
      if (c.kind !== 'progressive') continue;
      const o = fmtOption(c);
      if (!s.options.some((x) => x.id === o.id)) s.options.push(o);
      continue;
    }

    if (c.kind === 'hls') {
      const k = dedupKey(c.url);
      if (variantUrls.has(k) || (c.hint === true && hintVariantUrls.has(k))) continue;
      const s = base('hls:' + k, 'hls', c);
      const info = hlsInfo[c.url];
      if (!info) { s.probing = true; continue; }
      if (!info.ok || info.segments === 0) { s.probeFailed = true; continue; }
      if (typeof info.duration === 'number') s.duration = info.duration;
      if (info.encrypted) { s.locked = lockOf('encrypted-hls'); continue; }
      if (info.live) s.live = true;
      if (info.kind === 'master') { s.options = hlsOptions(info); s._master = true; }
      else {
        // One quality. An fMP4 init gave the probe its size and tracks: no
        // sound makes it a video-only option, which gets no MP3 rows.
        s.options = [{
          id: hash('o:' + c.url), group: info.hasAudio === false ? 'video' : 'av', container: 'MP4',
          width: info.width || null, height: info.height || null,
          bitrateKbps: null, sizeBytes: info.bytes || null, sizeIsEstimate: false, hlsVariantUrl: c.url, hlsAudioUrl: null,
        }];
      }
      continue;
    }

    if (c.kind === 'dash') {
      const s = base('dash:' + dedupKey(c.url), 'dash', c);
      const info = hlsInfo[c.url];
      if (!info) { s.probing = true; continue; }
      if (!info.ok || info.kind !== 'dash') { s.probeFailed = true; continue; }
      if (typeof info.duration === 'number') s.duration = info.duration;
      if (info.encrypted) { s.locked = lockOf('drm'); continue; }
      if (info.live) s.live = true;
      s.options = dashOptions(c.url, info, ctx.language);
      if (!s.options.length) s.probeFailed = true; // no quality this extension can save
      continue;
    }

    // progressive file — unless it turned out to be a web page / JSON
    if (c.notMedia || isNonMediaType(c.contentType)) continue;
    const s = base('file:' + dedupKey(c.url), 'file', c);
    const o = fmtOption(c);
    const prev = s.options[0];
    if (!prev) s.options.push(o);
    else if (!prev.sizeBytes && o.sizeBytes) s.options[0] = { ...o, id: prev.id };
  }

  for (const s of groups.values()) if (s.live) makeLive(s);
  mergeLiveHls(groups);
  mergeSameVideoHls(groups);

  const all = [];
  let hiddenCount = 0;
  for (const s of groups.values()) {
    if (s.kind === 'fmt' && s.options.length === 0) {
      if (s._ciphered) s.locked = lockOf('ciphered');
      else continue; // nothing usable and nothing to explain
    }
    if (!s.title) s.title = pageTitle || 'Video';
    if (ctx.renames && ctx.renames[s.id]) s.customName = ctx.renames[s.id];
    finish(s, settings);
    delete s._ciphered; delete s._hint; delete s.key; delete s._lastAt; delete s._master;

    // "N hidden" (reveal) shows the junk-filtered cards and clears the user's
    // hidden list; a card hidden after that hides again.
    const userHidden = ctx.hidden && ctx.hidden.has(s.id);
    const junk = !ctx.reveal && settings.hideJunk && isJunk(s, ctx.mainVideo);
    if (userHidden || junk) { hiddenCount++; continue; }
    all.push(s);
  }

  return { sources: sortSources(all, settings.sort, ctx.mainVideo), hiddenCount };
}
