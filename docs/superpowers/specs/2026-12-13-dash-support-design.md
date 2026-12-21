# MPEG-DASH (`.mpd`) support — design
Status: implemented (merged to master).

Date: 2026-12-13 · Size: project · Backlog item "MPEG-DASH (`.mpd`) support"

## Why

The user wants to download videos from generic sites that stream with MPEG-DASH. Today a
`.mpd` is detected and shown as a **DASH** card whose **⤓ Get** is disabled ("DASH not
supported yet"). DASH cards should work like HLS cards do now: a quality list (video + audio,
audio only, MP3), one-click download, progress, cancel, the same file naming.

## Goals

- A `.mpd` card lists the manifest's qualities and downloads the chosen one as an MP4 (video
  joined with the best matching audio), M4A (audio only) or MP3 (320/192/128), through the
  same queue, offscreen download and ffmpeg.wasm mux the HLS path uses.
- Works on generic sites: all three common segment layouts — `SegmentTemplate` (with
  `$Number$` or `SegmentTimeline`/`$Time$`), `SegmentList`, `SegmentBase` (one file per
  quality).
- Protected (`ContentProtection`, DRM) and live (`type="dynamic"`) manifests are **locked**
  cards with a clear reason, like encrypted / live HLS.

## Non-goals

- Vimeo's `files.dash` URL: it is Vimeo's own JSON playlist, not an MPD. `content/vimeo.js`
  sends it as an extractor capture (`extractor: true`), which the extractor branch of
  `buildSources` already drops (no card). *Builder's call:* keep that; **extractor DASH
  captures are not probed** (no wasted fetch of the JSON). A non-extractor URL that answers
  JSON instead of XML still fails cleanly ("Couldn’t read this stream").
- DRM decryption, live/dynamic recording (separate backlog item), video-frame previews for
  DASH cards (the site thumbnail or the ▶ placeholder is shown), hint scanning of `.mpd` URLs
  in page scripts, merging two different `.mpd` files of the same video into one card.
- No UI redesign: DASH cards use the existing card, dropdown and menus.

## Anti-goals

- A DASH download that silently produces a broken or silent file. If the picked quality
  cannot be fetched or joined, the job fails with a readable error.
- Slowing down or breaking HLS, file or YouTube downloads.

## Constraints

- The service worker has no `DOMParser`, and the unit tests run in plain `node --test`
  (no DOM). No new dependencies.
- ffmpeg.wasm (vendored 0.12 core) has no network access: the extension fetches the pieces.
- Requests stay `credentials: 'omit'`; the site's Referer comes from the existing
  `referer.js` session rules.
- Tests: `npm test` all pass; `npm run e2e` all pass. Commits end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.

## Approaches (the user picked 1)

1. **Own small MPD reader in plain JS (chosen).** One module reads just the XML the extension
   needs (`MPD`, `Period`, `AdaptationSet`, `Representation`, `BaseURL`, the three segment
   layouts, `ContentProtection`). Used by the service worker (cards) and the offscreen
   document (segment list). Unit-testable in node, no dependency. Risk: odd XML — covered by
   tests built from real-world manifest shapes.
2. **`DOMParser` in the offscreen document.** Sturdier XML, but every `.mpd` probe would need
   the offscreen document open (today it opens only for downloads and frames), and tests
   would need a DOM shim (new dev dependency).
3. **Give the MPD to ffmpeg.wasm.** Not possible: no network in the wasm core.

## Design

### 1. MPD reader — `offscreen/mpd-parser.js` (ES module, no DOM)

- A tiny XML tokenizer: elements, attributes (quoted either way), self-closing tags, text
  content (for `BaseURL`), comments / `<?xml?>` skipped, entities `&amp; &lt; &gt; &quot;
  &apos;` decoded. Namespaced names match on the local part (`mpd:Period` = `Period`).
- `parseMpd(text, mpdUrl)` returns:
  ```
  { live, encrypted, duration,        // seconds; mediaPresentationDuration or the period's
    period: { index, duration },      // the period used (see below)
    video: [Rep], audio: [Rep] }
  Rep = { key, id, bandwidth, width, height, frameRate, codecs, mimeType, lang, label,
          hosts }                     // hosts: hostnames its pieces come from
  ```
  - `live` = `MPD@type === 'dynamic'`. `encrypted` = any `ContentProtection` in the period
    used (MPD-level, AdaptationSet or Representation).
  - Video vs audio from `contentType`, else `mimeType` (`video/…`, `audio/…`), else codecs.
    Text/image adaptation sets (subtitles, thumbnails) are ignored.
  - Attributes inherit AdaptationSet → Representation (mimeType, codecs, width, height,
    frameRate incl. `30000/1001`, lang, segment info). `SegmentTemplate`/`SegmentList`/
    `SegmentBase` inherit Period → AdaptationSet → Representation, with attribute-level
    override.
  - Durations are ISO 8601 (`PT1H2M3.5S`, also `P1DT…`).
  - **Several periods:** use the longest one (short periods are usually ads or idents).
  - `key` is stable and opaque: `<periodIndex>/<adaptationSetIndex>/<representationId or
    index>`.
- `mpdSegments(text, mpdUrl, key)` returns `{ segments: [{url, byteRange?}] }` for one
  representation, init piece first (when there is one), ready for the existing
  `downloadSegments()` (which already sends `Range` for `byteRange`):
  - **BaseURL** resolution: MPD URL → MPD `BaseURL` → Period → AdaptationSet →
    Representation, each relative to the previous (first `BaseURL` at each level).
  - **SegmentTemplate:** `initialization` + `media` with `$RepresentationID$`, `$Number$`,
    `$Time$`, `$Bandwidth$`, `$$`, and width formats (`$Number%05d$`). With
    `SegmentTimeline`: walk `S@t/@d/@r` (`r=-1` repeats to the period end), `$Time$` = each
    start, `$Number$` = `startNumber` + index. Without a timeline: count =
    `ceil(periodDuration * timescale / duration)`, numbers from `startNumber` (default 1).
  - **SegmentList:** `Initialization@sourceURL`/`@range`, then each `SegmentURL@media`
    (default: the BaseURL) with optional `@mediaRange`.
  - **SegmentBase:** one file (the BaseURL). If `Initialization@range` is given it is not
    needed separately: the whole file is fetched in order. The file is fetched in byte ranges
    of 4 MB (progress, retries per piece) when its size is known from a `Range: bytes=0-0`
    request's `Content-Range`; otherwise as one piece.
  - Throws a readable error for an unknown key, an empty representation or a layout it
    cannot expand.

### 2. Probe (service worker) — `background/dash-probe.js`

- `probeDash(url, fetchImpl = fetch)` → DashInfo, never throws:
  `{ok:false}` on failure, else
  `{ok:true, kind:'dash', duration, live, encrypted, video:[Rep], audio:[Rep]}`.
  A Vimeo-style JSON answer (not XML / no `<MPD`) is `{ok:false}`.
- `addCapture` probes non-extractor `kind === 'dash'` captures exactly like `'hls'` ones (after the
  Referer rule), and Force detection re-probes failed ones. The result is stored in the same
  per-URL probe cache (`hlsInfo` map + `hls:<url>` session keys) so restore / prune need no
  change; entries are told apart by `kind: 'dash'`.

### 3. Cards — `background/sources.js`

The `dash` branch becomes like the HLS one: unprobed → `probing`; failed → `probeFailed`
(card says "Couldn’t read this stream"); `live` → `lockOf('live')`; `encrypted` → new lock
reason `'drm'` with hint "This stream is protected (DRM) and can't be downloaded.";
otherwise options:

- **Video + audio (`av`)**: one per video representation, paired with the default audio
  (below). If there is no audio at all, these rows are `video` group ("no sound").
- **Audio only (`audio`, M4A)**: one per audio language/label (best bandwidth each).
- **MP3** rows come from the existing `mp3Options` using the default audio.
- Option fields: `dashUrl` (the MPD URL), `dashVideo` (video key or null), `dashAudio`
  (audio key or null), plus the usual `width/height/fps/codecs/bitrateKbps/sizeBytes`
  (estimate from bandwidth × duration, video + audio). Ids hash the MPD URL + keys.
- **Default audio** (*designer's call*), first rule that picks one audio adaptation set wins:
  1. the set with `<Role value="main">`;
  2. the set whose `lang` matches the browser language (`navigator.language`, primary
     subtag, e.g. `en` matches `en-GB`);
  3. the first audio set in manifest order (manifests list the main track first).
  Within that set: the representation in the same container family as the video (MP4 vs
  WebM, see Containers), AAC (`mp4a`) first, then highest bandwidth.
- **Containers** (*designer's call*: every downloadable quality is listed, in a container
  that can hold it — never a file that fails to mux):
  - **MP4 / M4A** when all picked tracks are MP4-family: video `avc1/avc3/hvc1/hev1/av01/
    vp09` in `video/mp4` segments, audio `mp4a/ac-3/ec-3` in `audio/mp4` segments.
  - **WEBM** when all picked tracks are WebM segments (`video/webm`, `audio/webm`:
    VP8/VP9/AV1 + Opus/Vorbis).
  - **MKV** for any other mix (e.g. MP4 video + Opus audio); MKV holds all of them.
  - The row's `container` says which, so the label, file extension (`effectiveFilename`
    already maps WEBM/MKV) and ffmpeg output name follow. `collapseSameQuality` already
    prefers H.264 rows per height, so MP4 rows win where a site offers both.
  - A manifest whose qualities all fail these rules (unknown codecs) is a card with no
    options: "Couldn’t read this stream".
- Existing rules then apply unchanged: `collapseSameQuality` (prefers H.264 per height),
  `pickDefault`, junk filter, hidden, renames, sorting.

### 4. Download

- `downloads.js` `kindOf`: an option with `dashUrl` → new job kind `'dash'` (checked before
  `mp3Kbps`, so DASH MP3 rows are `dash` jobs too). `usesFfmpeg` covers `'dash'`.
- Service worker, when a DASH job starts: ensure Referer rules for the picked
  representations' `hosts` (pieces may live on another CDN than the `.mpd`), then send the
  offscreen `start` message with `dashUrl`, `dashVideo`, `dashAudio`, `mode`, `mp3Kbps`,
  `title`.
- Offscreen `runJob`: tracks get their segment list from `fetch(mpd)` + `mpdSegments()`
  instead of `fetchMediaPlaylist()`; everything after that (write to ffmpeg FS, `concat:`,
  map video + audio, `-c copy`, MP3 args, progress, cancel, cleanup) is shared; the output
  file extension follows the option's container (`.mp4/.m4a/.webm/.mkv`, MP3 as today). The
  `aac_adtstoasc` filter is only for MPEG-TS input and is skipped for DASH.
- Errors: HTTP 403/404 on pieces → existing segment errors; parser errors → the job's
  error text.

### 5. Popup

- Remove the special `dash` branch in `popup/card.js` so DASH cards render like HLS cards
  (badge stays **DASH**). Lock reason `drm` uses the standard locked card.
- README: feature matrix row for DASH becomes supported; Privacy line mentions `.mpd`
  manifests are read to list qualities.

## Tests

- **Unit, MPD reader:** SegmentTemplate + `$Number$` (count from duration, `%05d`);
  SegmentTimeline + `$Time$` with `r` repeats incl. `r=-1`; SegmentList with and without
  ranges; SegmentBase with and without known size; BaseURL chain (absolute and relative at
  several levels); inheritance AdaptationSet → Representation; namespaced tags, comments,
  entities; ISO durations; longest period chosen; `ContentProtection` → encrypted;
  `type="dynamic"` → live; text adaptation sets ignored; unknown key throws.
- **Unit, probe:** XML → info; JSON (Vimeo) → `{ok:false}`; HTTP error → `{ok:false}`.
- **Unit, sources:** DASH card options (av pairs, audio rows per language, MP3 rows,
  no-audio → video group), locked drm/live, probing / failed states, default audio rules
  (Role main, browser language, first set; AAC within the set), containers (MP4, WEBM,
  MKV mix), extractor DASH capture → no card and no probe.
- **Unit, queue:** `dashUrl` option → `'dash'` job, runs one at a time with other ffmpeg
  jobs; DASH MP3 row → `'dash'` job.
- **e2e:** fixture builds a DASH stream with ffmpeg (`-f dash`, fMP4, separate video at two
  heights + audio, SegmentTemplate). A page fetches the `.mpd`; the card lists both heights,
  downloads the MP4 (ffprobe: video + audio streams), and an MP3 row produces an MP3.
- **Unit, mux args:** a WebM-only DASH row produces a `.webm` output name; a mixed row
  `.mkv`.

## Left to the builder

- Tokenizer details, module split inside `offscreen/` (`mpd-parser.js` may be split if it
  grows), the exact 4 MB chunk constant.
- How `runJob` is generalised (a track resolver function vs. a flag), as long as HLS
  behaviour is unchanged and covered by the existing tests.
- Order of the tasks in the plan.
