/**
 * subtitles.js — saves one subtitle track of a card: a single file as it is,
 * or an HLS playlist of WebVTT pieces joined into one .vtt. Text only, so it
 * runs here without the offscreen page or the download queue.
 */

import { parseM3U8 } from '../offscreen/m3u8-parser.js';
import { rangeHeader } from '../offscreen/http-helpers.js';
import { effectiveFilename } from './source-view.js';
import { joinDownloadPath } from './filename-core.js';

const PARALLEL = 6;
const TIMEOUT_MS = 20000;
const MAX_CHARS = 20 * 1024 * 1024;
const TIME = /(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/g;
const TIMING = /^(?:\d+:)?\d{2}:\d{2}\.\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}\.\d{3}/;

const toMs = (h, m, s, ms) => ((+(h || 0) * 60 + +m) * 60 + +s) * 1000 + +ms;
const pad = (n, width = 2) => String(n).padStart(width, '0');
const fromMs = (t) => `${pad(Math.floor(t / 3600000))}:${pad(Math.floor(t / 60000) % 60)}:${pad(Math.floor(t / 1000) % 60)}.${pad(t % 1000, 3)}`;

/** How far a piece's X-TIMESTAMP-MAP moves its cues, in ms (0 without one). */
function mapOffset(header) {
  const map = /X-TIMESTAMP-MAP=(.+)/.exec(header);
  const mpegts = map && /MPEGTS:(\d+)/.exec(map[1]);
  const local = map && /LOCAL:(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/.exec(map[1]);
  return mpegts && local ? Math.round(+mpegts[1] / 90) - toMs(...local.slice(1)) : 0;
}

/** WebVTT pieces → one file; times are relative to the first piece's mapping. */
export function mergeVtt(pieces) {
  const styles = new Set();
  const cues = new Set();
  let first = null;
  for (const piece of pieces) {
    const blocks = piece.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
    if (!blocks[0].startsWith('WEBVTT')) throw new Error('This subtitle format is not supported.');
    const offset = mapOffset(blocks[0]);
    first ??= offset;
    for (const block of blocks.slice(1)) {
      const lines = block.replace(/\n+$/, '').split('\n');
      if (/^(STYLE|REGION)\b/.test(lines[0])) { styles.add(lines.join('\n')); continue; }
      const at = lines.findIndex((l) => TIMING.test(l));
      if (at < 0 || at > 1) continue;
      lines[at] = lines[at].replace(new RegExp(`^(${TIME.source})(\\s+-->\\s+)(${TIME.source})`), (...g) =>
        fromMs(Math.max(0, toMs(...g.slice(2, 6)) + offset - first)) + g[6] +
        fromMs(Math.max(0, toMs(...g.slice(8, 12)) + offset - first)));
      cues.add(lines.join('\n'));
    }
  }
  return ['WEBVTT', ...styles, ...cues].join('\n\n') + '\n';
}

export function createSubtitles({ fetchImpl = fetch, getTabState, getSettings, referers, download, toUrl }) {
  /** `ready` holds the hosts this save already has a Referer rule for. */
  async function get(url, pageUrl, ready, headers) {
    const host = new URL(url).host;
    if (!ready.has(host)) ready.set(host, referers.ensure(url, pageUrl));
    await ready.get(host);
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`The site refused the subtitle file (${res.status}).`);
    const text = await res.text();
    if (text.length > MAX_CHARS) throw new Error('The subtitle file is unexpectedly large.');
    return text;
  }

  async function fromPlaylist(url, pageUrl, ready) {
    const playlist = parseM3U8(await get(url, pageUrl, ready), url);
    if (playlist.kind !== 'media' || !playlist.segments.length) throw new Error('The subtitle list is empty.');
    if (playlist.encrypted || playlist.segments.some((s) => s.init)) throw new Error('This subtitle format is not supported.');
    const texts = new Array(playlist.segments.length);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < texts.length) {
        const i = next++;
        const { url: piece, byteRange: r } = playlist.segments[i];
        texts[i] = await get(piece, pageUrl, ready, r ? { Range: rangeHeader(r.offset, r.length) } : undefined);
      }
    }));
    return mergeVtt(texts);
  }

  return {
    async save({ tabId, sourceId, subtitleId }) {
      const { sources } = await getTabState(tabId);
      const source = sources.find((s) => s.id === sourceId);
      const track = source?.subtitles?.find((t) => t.id === subtitleId);
      if (!track) throw new Error('That subtitle track is no longer listed.');
      const ready = new Map();
      const text = track.format === 'hls'
        ? await fromPlaylist(track.url, source.pageUrl, ready)
        : await get(track.url, source.pageUrl, ready);
      const video = effectiveFilename(source, null, 'av').replace(/\.[^.]+$/, '');
      const lang = (track.lang || '').replace(/[^\w-]/g, '').slice(0, 20);
      const name = `${video}${lang ? '.' + lang : ''}.${track.format === 'ttml' ? 'ttml' : 'vtt'}`;
      const { folder } = await getSettings();
      await download({ url: toUrl(text, track.format), filename: joinDownloadPath(folder, name) });
      return {};
    },
  };
}
