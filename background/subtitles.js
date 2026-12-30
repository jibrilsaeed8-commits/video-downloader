/**
 * subtitles.js — saves one subtitle track of a card: a .vtt or .ttml file as it is,
 * or pieces and MP4-packed tracks (HLS or DASH) turned into one .vtt. Text only, so it
 * runs here without the offscreen page or the download queue.
 */

import { toVtt } from './subtitle-convert.js';
import { mpdSegments } from '../offscreen/mpd-parser.js';
import { parseM3U8 } from '../offscreen/m3u8-parser.js';
import { rangeHeader } from '../offscreen/http-helpers.js';
import { effectiveFilename } from './source-view.js';
import { joinDownloadPath } from './filename-core.js';

const PARALLEL = 6;
const TIMEOUT_MS = 20000;
const MAX_BYTES = 40 * 1024 * 1024;

export function createSubtitles({ fetchImpl = fetch, getTabState, getSettings, referers, download, toUrl }) {
  /** One save's fetches: a Referer rule once per host, and a cap on the total. */
  function fetcher(pageUrl) {
    const ready = new Map();
    let total = 0;
    return async function get(url, range) {
      const host = new URL(url).host;
      if (!ready.has(host)) ready.set(host, referers.ensure(url, pageUrl));
      await ready.get(host);
      const headers = range ? { Range: rangeHeader(range.offset, range.length) } : undefined;
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`The site refused the subtitle file (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      total += bytes.length;
      if (total > MAX_BYTES) throw new Error('The subtitle file is unexpectedly large.');
      return bytes;
    };
  }

  const textOf = (bytes) => new TextDecoder().decode(bytes);

  /** The pieces' bytes, in order, a few at a time. */
  async function fetchAll(get, segments) {
    const out = new Array(segments.length);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < out.length) {
        const i = next++;
        out[i] = await get(segments[i].url, segments[i].byteRange);
      }
    }));
    return out;
  }

  async function playlistPieces(get, url) {
    const playlist = parseM3U8(textOf(await get(url)), url);
    if (playlist.kind !== 'media' || !playlist.segments.length) throw new Error('The subtitle list is empty.');
    if (playlist.encrypted) throw new Error('These subtitles are encrypted.');
    return fetchAll(get, playlist.segments);
  }

  /** The track's file as text, with its extension. */
  async function read(track, get) {
    if (track.format === 'vtt' || track.format === 'ttml') {
      return { ext: track.format, text: textOf(await get(track.url)) };
    }
    let pieces;
    if (track.format === 'hls') pieces = await playlistPieces(get, track.url);
    else if (track.format === 'mp4') pieces = [await get(track.url)];
    else pieces = await fetchAll(get, mpdSegments(textOf(await get(track.url)), track.url, track.key).segments);
    return { ext: 'vtt', text: toVtt(pieces, track.timeOffset) };
  }

  return {
    async save({ tabId, sourceId, subtitleId }) {
      const { sources } = await getTabState(tabId);
      const source = sources.find((s) => s.id === sourceId);
      const track = source?.subtitles?.find((t) => t.id === subtitleId);
      if (!track) throw new Error('That subtitle track is no longer listed.');
      const { ext, text } = await read(track, fetcher(source.pageUrl));
      const video = effectiveFilename(source, null, 'av').replace(/\.[^.]+$/, '');
      const lang = (track.lang || '').replace(/[^\w-]/g, '').slice(0, 20);
      const name = `${video}${lang ? '.' + lang : ''}.${ext}`;
      const { folder } = await getSettings();
      await download({ url: toUrl(text, ext), filename: joinDownloadPath(folder, name) });
      return {};
    },
  };
}
