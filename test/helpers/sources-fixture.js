// Shared fixtures for the sources-*.test.js files.

import { buildSources } from '../../background/sources.js';
import { DEFAULT_SETTINGS } from '../../background/settings.js';

export const S = DEFAULT_SETTINGS;
let n = 0;
export function cap(o) {
  return { id: 'c' + (++n), kind: 'progressive', foundAt: 1000 + n, source: 'network', extractor: false, pageUrl: 'https://site.test/watch', ...o };
}
export function ctx(o = {}) {
  return { settings: S, hls: {}, mainVideo: null, renames: {}, hidden: new Set(), pageTitle: 'Page', favicon: null, reveal: false, ...o };
}
/** Options the site offers (not the MP3 conversions added to every card with sound). */
export const notMp3 = (o) => !o.mp3Kbps;
export const yt = (o) => cap({ extractor: true, source: 'youtube', videoId: 'v1', title: 'My Video', duration: 600, pageUrl: 'https://www.youtube.com/watch?v=v1', ...o });

export const MASTER = 'https://cdn.test/master.m3u8';
export const masterInfo = {
  ok: true, kind: 'master', duration: 100, encrypted: false, live: false, segments: 50,
  variants: [
    { url: 'https://cdn.test/720.m3u8', width: 1280, height: 720, bandwidth: 4_000_000, audioUrl: 'https://cdn.test/aud.m3u8', hasAudio: true },
    { url: 'https://cdn.test/1080.m3u8', width: 1920, height: 1080, bandwidth: 8_000_000, audioUrl: 'https://cdn.test/aud.m3u8', hasAudio: true },
  ],
  audioOnly: [{ url: 'https://cdn.test/aud.m3u8', name: 'en' }],
};

export const qMaster = (q, h, bw, dur = 840) => ({
  ok: true, kind: 'master', duration: dur, encrypted: false, live: false, segments: 84,
  variants: [{ url: `https://cdn.test/${q}/index.m3u8`, width: Math.round(h * 16 / 9), height: h, bandwidth: bw, audioUrl: null, hasAudio: true }],
  audioOnly: [],
});

// --- DASH cards -------------------------------------------------------------
export const MPD = 'https://cdn.test/v/a.mpd';
let repN = 0;
export const vRep = (h, o = {}) => ({ key: `0/0/${repN++}`, id: 'v' + h, bandwidth: h * 3000, width: Math.round(h * 16 / 9), height: h,
  frameRate: 25, codecs: 'avc1.64001f', mimeType: 'video/mp4', family: 'mp4', lang: null, role: null, label: null, setIndex: 0, ...o });
export const aRep = (set, o = {}) => ({ key: `0/${set}/${repN++}`, id: 'a' + repN, bandwidth: 128000, width: null, height: null,
  frameRate: null, codecs: 'mp4a.40.2', mimeType: 'audio/mp4', family: 'mp4', lang: null, role: null, label: null, setIndex: set, ...o });
export const dashInfo = (o) => ({ ok: true, kind: 'dash', duration: 600, live: false, encrypted: false, video: [], audio: [], hosts: ['cdn.test'], ...o });
export const dashCard = (info, extra = {}) => buildSources([cap({ url: MPD, kind: 'dash' })], ctx({ hls: { [MPD]: info }, ...extra }));
export const real = (s) => s.options.filter(notMp3);
