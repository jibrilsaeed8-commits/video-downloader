/**
 * source-options.js — pure: the dropdown rows of a card (file formats, HLS
 * variants, DASH representations, MP3 conversions, live rows), their order
 * and the preselected one. No chrome.* APIs here.
 */

import { extLabel } from './filename-core.js';

const LOCK_HINTS = {
  ciphered: 'YouTube only serves these streams to its own player. Command-line tools such as yt-dlp can still download them.',
  'encrypted-hls': 'This stream is encrypted and this extension can\'t decrypt it.',
  'live-none': 'This live stream has no quality this extension can record.',
  drm: 'This stream is protected (DRM) and can\'t be downloaded.',
};

/** FNV-1a 32-bit → 8 hex chars. Stable ids for sources/options. */
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function lockOf(reason) {
  return { reason, hint: LOCK_HINTS[reason] };
}

function estimate(bitsPerSec, duration) {
  if (!bitsPerSec || !duration) return null;
  return Math.round(bitsPerSec * duration / 8);
}

/** Order options: av, video, audio (MP3 first); tallest first, then highest bitrate. */
export function orderOptions(opts) {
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

export function fmtOption(c) {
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
const MP3_KBPS = [320, 192, 128];
/** Bitrate of the one MP3 row each other named audio track (a dubbed language) gets. */
const TRACK_MP3_KBPS = 192;
/** Height MP3 conversion prefers when it has to take the audio out of a video stream. */
const MP3_SOURCE_MIN_HEIGHT = 360;

export function hlsOptions(info) {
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

export function dashOptions(url, info, language) {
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
export function collapseSameQuality(options) {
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

/** One MP3 row; `from` is what the id hashes, `extra` the source fields (url, hls*, dash*, name…). */
function mp3Row(source, kbps, from, extra) {
  return {
    id: hash('o:mp3:' + kbps + ':' + from),
    group: 'audio', container: 'MP3', mp3Kbps: kbps,
    width: null, height: null, bitrateKbps: kbps,
    sizeBytes: estimate(kbps * 1000, source.duration),
    sizeIsEstimate: true,
    ...extra,
  };
}

export function mp3Options(source) {
  const base = mp3Base(source);
  if (!base) return [];
  if (base.dashUrl) {
    // From the audio track; a stream whose video carries the sound uses that.
    const dashAudio = base.dashAudio || null;
    const dashVideo = dashAudio ? null : base.dashVideo;
    const from = base.dashUrl + '|' + (dashAudio || dashVideo);
    return MP3_KBPS.map((k) => mp3Row(source, k, from, {
      url: null, hlsVariantUrl: null, hlsAudioUrl: null,
      dashUrl: base.dashUrl, dashVideo, dashAudio,
    }));
  }
  const from = base.hlsVariantUrl || base.url;
  const main = MP3_KBPS.map((k) => mp3Row(source, k, from, {
    url: base.hlsVariantUrl ? null : base.url,
    hlsVariantUrl: base.hlsVariantUrl || null,
    hlsAudioUrl: null,
  }));
  // Other named HLS audio tracks (YouTube's dubbed languages): one MP3 row each.
  const tracks = source.options.filter((o) => o.group === 'audio' && o.hlsVariantUrl && o.name
    && !o.mp3Kbps && o.hlsVariantUrl !== base.hlsVariantUrl);
  return main.concat(tracks.map((t) => mp3Row(source, TRACK_MP3_KBPS, t.hlsVariantUrl, {
    name: t.name, mp3Of: t.id,
    url: null, hlsVariantUrl: t.hlsVariantUrl, hlsAudioUrl: null,
  })));
}

/** A live row: recorded, so no size (an estimate from the window would be tiny, and junk-filtered). */
export const liveRow = (o) => ({ ...o, live: true, sizeBytes: null, sizeIsEstimate: false });

/**
 * A live stream is recorded, not downloaded: keep only its HLS and DASH
 * qualities (a YouTube live card's file formats aren't complete files), mark
 * them live, and drop the duration, which is only the playlist window.
 */
export function makeLive(s) {
  s.duration = null;
  if (s.locked || s.probing || s.probeFailed) return;
  s.options = s.options.filter((o) => o.hlsVariantUrl || o.dashUrl).map(liveRow);
  if (!s.options.length) s.locked = lockOf('live-none');
}
