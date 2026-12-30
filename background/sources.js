/**
 * sources.js — pure: turn a tab's raw captures into the cards the popup
 * shows ("sources"), each with its dropdown options.
 * No chrome.* APIs here; the service worker supplies everything via ctx.
 */

import { isNonMediaType } from './file-check.js';
import { dedupKey } from './capture-store.js';
import { cleanTitle, isJunk, sortSources, frameTarget, effectiveFilename } from './source-view.js';
import {
  hash, lockOf, orderOptions, pickDefault, fmtOption, hlsOptions, dashOptions,
  collapseSameQuality, mp3Options, liveRow, makeLive,
} from './source-options.js';
import { mergeSameVideoHls, mergeLiveHls } from './source-merge.js';

export { cleanTitle, pickDefault, frameTarget, isJunk, sortSources, effectiveFilename };

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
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

/**
 * Variant URLs of every probed master: their media playlists fold in.
 * A hint master's variants fold away only other hints: a media playlist the
 * player really loaded keeps its own card.
 * @returns {{variantUrls: Set<string>, hintVariantUrls: Set<string>}}
 */
function collectVariantUrls(captures, hlsInfo) {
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
  return { variantUrls, hintVariantUrls };
}

/** How a DASH subtitle track is fetched and read, or null if it can't be. */
function dashSubtitleFormat(t) {
  const mime = t.mimeType || '';
  const kind = /ttml/i.test(mime) ? 'ttml' : /vtt/i.test(mime) ? 'vtt'
    : /mp4/i.test(mime) && /^(wvtt|stpp)/i.test(t.codecs || '') ? 'mp4' : null;
  if (!kind) return null;
  return t.url ? kind : 'dash'; // no single file: the manifest lists its pieces
}

/** The manifest's subtitle tracks, added to the card. `manifestUrl`: the .mpd they came from. */
function addSubtitles(s, info, manifestUrl) {
  for (const t of info.subtitles || []) {
    const format = info.kind === 'dash' ? dashSubtitleFormat(t) : 'hls';
    const url = format === 'dash' ? manifestUrl : t.url;
    if (!format || !url) continue;
    const id = hash('sub:' + url + ' ' + (t.key || ''));
    if (s.subtitles?.some((x) => x.id === id)) continue;
    (s.subtitles ||= []).push({
      id, url, lang: t.lang, name: t.name, forced: !!t.forced, format,
      ...(t.key ? { key: t.key } : {}), ...(t.timeOffset ? { timeOffset: t.timeOffset } : {}),
    });
  }
}

/** YouTube's caption tracks, fetched by the yt-dlp helper. */
function addCaptions(s, captions) {
  if (s.subtitles || !Array.isArray(captions)) return;
  const list = captions.slice(0, 100).filter((t) => t && /^[A-Za-z0-9-]{2,20}$/.test(t.lang || '')).map((t) => ({
    id: hash('yt:' + t.lang + (t.auto ? ':auto' : '')), lang: t.lang,
    name: String(t.name || t.lang).slice(0, 100), auto: t.auto === true, forced: false, format: 'yt',
  }));
  if (list.length) s.subtitles = list;
}

/** The card `key` names (made on first sight), with capture `c`'s details folded in. */
function cardFor(groups, ctx, key, kind, c) {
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
  s.pageUrl ||= c.pageUrl || null;
  s.foundAt = Math.min(s.foundAt, c.foundAt || s.foundAt);
  s._lastAt = Math.max(s._lastAt || 0, c.foundAt || 0);
  if (!s.thumbnail && c.thumbnail) s.thumbnail = c.thumbnail;
  if (!s.frame && c.frame) s.frame = c.frame;
  if (s.duration == null && typeof c.duration === 'number') s.duration = c.duration;
  if (!s.title && c.title) s.title = cleanTitle(c.title);
  if (!s.urls.includes(c.url)) s.urls.push(c.url);
  return s;
}

/** A site extractor's format (YouTube): an option on the video's `fmt` card. */
function addExtractorCapture(groups, ctx, hlsInfo, c) {
  const key = 'fmt:' + (c.source || hostOf(c.pageUrl)) + ':' + (c.videoId || c.pageUrl || '');
  const s = cardFor(groups, ctx, key, 'fmt', c);
  if (c.source === 'youtube' && /^[\w-]{11}$/.test(c.videoId || '')) s.ytId = c.videoId;
  if (s.ytId) addCaptions(s, c.captions);
  if (c.ciphered || c.kind === 'ciphered') { s._ciphered++; return; }
  if (c.kind === 'hls') {
    const info = hlsInfo[c.url];
    if (!info || !info.ok) return;
    if (info.encrypted) return;
    if (info.live) s.live = true;
    else addSubtitles(s, info);
    s.options.push(...hlsOptions(info).map((o) => ({ ...o, id: hash('o:fmt-hls:' + (o.hlsVariantUrl || '')) })));
    return;
  }
  if (c.kind !== 'progressive') return;
  const o = fmtOption(c);
  if (!s.options.some((x) => x.id === o.id)) s.options.push(o);
}

/** An HLS playlist: its own card, unless it is a variant of a probed master. */
function addHlsCapture(groups, ctx, hlsInfo, { variantUrls, hintVariantUrls }, c) {
  const k = dedupKey(c.url);
  if (variantUrls.has(k) || (c.hint === true && hintVariantUrls.has(k))) return;
  const s = cardFor(groups, ctx, 'hls:' + k, 'hls', c);
  const info = hlsInfo[c.url];
  if (!info) { s.probing = true; return; }
  if (!info.ok || info.segments === 0) { s.probeFailed = true; return; }
  if (typeof info.duration === 'number') s.duration = info.duration;
  if (info.encrypted) { s.locked = lockOf('encrypted-hls'); return; }
  if (info.live) s.live = true;
  else addSubtitles(s, info);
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
}

/** A DASH manifest: one card with a row per usable quality. */
function addDashCapture(groups, ctx, hlsInfo, c) {
  const s = cardFor(groups, ctx, 'dash:' + dedupKey(c.url), 'dash', c);
  const info = hlsInfo[c.url];
  if (!info) { s.probing = true; return; }
  if (!info.ok || info.kind !== 'dash') { s.probeFailed = true; return; }
  if (typeof info.duration === 'number') s.duration = info.duration;
  if (info.encrypted) { s.locked = lockOf('drm'); return; }
  if (info.live) s.live = true;
  else addSubtitles(s, info, c.url);
  s.options = dashOptions(c.url, info, ctx.language);
  if (!s.options.length) s.probeFailed = true; // no quality this extension can save
}

/** A progressive file — unless it turned out to be a web page / JSON. */
function addFileCapture(groups, ctx, c) {
  if (c.notMedia || isNonMediaType(c.contentType)) return;
  const s = cardFor(groups, ctx, 'file:' + dedupKey(c.url), 'file', c);
  const o = fmtOption(c);
  const prev = s.options[0];
  if (!prev) s.options.push(o);
  else if (!prev.sizeBytes && o.sizeBytes) s.options[0] = { ...o, id: prev.id };
}

/**
 * Title, rename and finish each card, then drop the ones nothing can be done
 * with and count the ones hidden (by the user, or as junk).
 * @returns {{all: object[], hiddenCount: number}}
 */
function finalizeCards(groups, ctx) {
  const settings = ctx.settings;
  const pageTitle = cleanTitle(ctx.pageTitle || '');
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
  return { all, hiddenCount };
}

/**
 * @param {object[]} captures  raw MediaEntry captures for one tab
 * @param {object} ctx  { settings, hls: {url: HlsInfo|DashInfo}, mainVideo, renames,
 *                        hidden: Set, pageTitle, favicon, reveal, language }
 * @returns {{sources: object[], hiddenCount: number}}
 */
export function buildSources(captures, ctx) {
  const hlsInfo = ctx.hls || {};
  const groups = new Map();
  const variants = collectVariantUrls(captures, hlsInfo);

  for (const c of captures) {
    if (c.extractor) addExtractorCapture(groups, ctx, hlsInfo, c);
    else if (c.kind === 'hls') addHlsCapture(groups, ctx, hlsInfo, variants, c);
    else if (c.kind === 'dash') addDashCapture(groups, ctx, hlsInfo, c);
    else addFileCapture(groups, ctx, c);
  }

  for (const s of groups.values()) if (s.live) makeLive(s);
  mergeLiveHls(groups);
  mergeSameVideoHls(groups);

  const { all, hiddenCount } = finalizeCards(groups, ctx);
  return { sources: sortSources(all, ctx.settings.sort, ctx.mainVideo), hiddenCount };
}
