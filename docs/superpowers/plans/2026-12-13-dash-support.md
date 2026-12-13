# MPEG-DASH Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `.mpd` cards list their qualities and download as MP4/M4A/WEBM/MKV or MP3 through the existing queue, offscreen fetch and ffmpeg.wasm mux.

**Architecture:** A DOM-free MPD reader (`offscreen/mpd-parser.js`) is shared by a service-worker probe (`background/dash-probe.js`, cards) and the offscreen download job (segment lists). `sources.js` turns a probe into options carrying `dashUrl/dashVideo/dashAudio/container`; the queue runs them as a new ffmpeg job kind `'dash'`; offscreen `runJob` gets its tracks' pieces from the MPD instead of an HLS playlist and names its output by container.

**Tech Stack:** Chromium MV3, plain JS (ES modules in background/offscreen/popup), `node --test`, Playwright e2e with ffmpeg-built fixtures.

**Spec:** `docs/superpowers/specs/2026-12-13-dash-support-design.md`

## Global Constraints

- No `DOMParser`, no new dependencies; parser runs in the service worker and in node tests.
- Requests `credentials: 'omit'`; Referer via `referer.js` rules.
- Protected (`ContentProtection`) → locked, reason `'drm'`, hint "This stream is protected (DRM) and can't be downloaded." Live (`MPD@type="dynamic"`) → `lockOf('live')`.
- Several periods: use the longest.
- Extractor DASH captures (`extractor: true`, Vimeo JSON) are never probed and make no card.
- Containers: MP4/M4A when all picked tracks are MP4-family (video `avc1/avc3/hvc1/hev1/av01/vp09` in `video/mp4`; audio `mp4a/ac-3/ec-3` in `audio/mp4`); WEBM when all are `video/webm`/`audio/webm`; MKV otherwise.
- Default audio set: `Role value="main"` → `lang` matching browser language primary subtag → first audio set; within it: same container family as the video, `mp4a` first, then highest bandwidth.
- HLS, file, YouTube behaviour unchanged. `npm test` and `npm run e2e` all pass. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.

## Review Focus

1. A 2-hour manifest with 2 s pieces (3600 per track) expands correctly and fast. → Task 2 test.
2. `SegmentTimeline` with `r="-1"` on the last `S`, and a period with no `@duration` (uses `mediaPresentationDuration`). → Task 2 test.
3. A `.mpd` URL that answers JSON or HTML gives `{ok:false}` and a "Couldn’t read this stream" card, never a crash. → Task 3 + Task 4 tests.
4. An Opus-only audio manifest never offers an M4A/MP4 row that would fail to mux. → Task 4 test.
5. HLS jobs still send the same offscreen message and get `.mp4`/`.m4a` with `aac_adtstoasc`. → Task 5 test.

---

### Task 1: MPD reader — manifest facts

**Files:**
- Create: `offscreen/mpd-parser.js`
- Test: `test/mpd-parser.test.js`

**Interfaces:**
- Produces:
  - `export function parseXml(text: string): Node` — `Node = {name: string /* local name, prefix dropped */, attrs: {[k]: string /* entities decoded */}, children: Node[], text: string}`; root is a synthetic `{name:'#root'}`. Skips `<?…?>`, `<!--…-->`, `<!DOCTYPE…>`; handles `'`/`"` attrs, self-closing tags, CDATA as text.
  - `export function isoDuration(s: string): number|null` — seconds from `P[nD]T[nH][nM][n.nS]`.
  - `export function parseMpd(text: string, mpdUrl: string): MpdInfo` — throws `Error('Not a DASH manifest')` when there is no `MPD` element.
    `MpdInfo = {live, encrypted, duration, periodIndex, video: Rep[], audio: Rep[], hosts: string[]}`;
    `Rep = {key /* "p/a/r" indexes */, id, bandwidth, width, height, frameRate, codecs, mimeType, family /* 'mp4'|'webm'|null */, lang, role, label, setIndex}`.
  - `hosts`: hostnames of every resolved BaseURL / absolute template in the chosen period.

- [ ] **Step 1: Write the failing tests** in `test/mpd-parser.test.js` (fixtures as template strings in the file):
  - `parseXml`: `<mpd:MPD xmlns:mpd="x"><!-- c --><mpd:Period a='1'/><BaseURL>a&amp;b</BaseURL></mpd:MPD>` → root child `MPD` with children `Period` (attrs `{a:'1'}`) and `BaseURL` (text `a&b`).
  - `isoDuration('PT1H2M3.5S') === 3723.5`, `isoDuration('P1DT1S') === 86401`, `isoDuration('x') === null`.
  - `parseMpd` on a two-period manifest (period 0 `PT10S`, period 1 `PT600S`): `periodIndex === 1`, `duration === 600`; video reps 360/720 with `codecs` inherited from AdaptationSet, `frameRate` `30000/1001` → `29.97` (2 decimals), `family 'mp4'`; one audio rep `lang 'en'`; a `contentType="text"` set ignored (`video.length === 2`, `audio.length === 1`); `hosts` includes the CDN host from an absolute `BaseURL`.
  - `ContentProtection` inside an AdaptationSet → `encrypted === true`; `type="dynamic"` → `live === true`.
  - JSON text (`'{"clips":[]}'`) → throws `/Not a DASH manifest/`.
- [ ] **Step 2: Run** `node --test test/mpd-parser.test.js` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the four exports. Family: `mimeType` `video/mp4|audio/mp4` → `'mp4'`, `video/webm|audio/webm` → `'webm'`. Video/audio from `contentType`, else `mimeType` prefix, else codecs (`mp4a|opus|vorbis|ac-3|ec-3` → audio). `role` = `Role@value` of the set. Period duration: `Period@duration`, else `mediaPresentationDuration` minus `Period@start`, else `mediaPresentationDuration`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(dash): MPD reader — qualities, durations, DRM/live flags`

---

### Task 2: MPD reader — segment lists

**Files:**
- Modify: `offscreen/mpd-parser.js`
- Test: `test/mpd-parser.test.js`

**Interfaces:**
- Consumes: `parseXml`, `parseMpd` (Task 1).
- Produces:
  - `export function mpdSegments(text: string, mpdUrl: string, key: string): {segments: Array<{url: string, byteRange?: {offset: number, length: number}}>, wholeFile: boolean}` — init first when present. `wholeFile: true` only for SegmentBase (one entry, the file URL, no byteRange). Throws `Error('Unknown DASH quality')` for a bad key, `Error('DASH quality has no segments')` when empty.
  - `export function splitRanges(url: string, size: number, chunk = 4 * 1024 * 1024): Array<{url, byteRange}>` — consecutive ranges covering `[0, size)`.

- [ ] **Step 1: Write the failing tests:**
  - SegmentTemplate `$Number%05d$`, `duration=2`, `timescale=1`, `startNumber=1`, period 7 s → 4 media URLs `…/v720-00001.m4s`…`00004.m4s` after init `…/v720-init.mp4` (`$RepresentationID$`), relative to a nested BaseURL chain (MPD-level `cdn/`, Period `p1/`, Representation `v720/`) on `https://site.test/m/a.mpd?tok=1` → `https://site.test/m/cdn/p1/v720/…`.
  - SegmentTimeline: `<S t="0" d="2000" r="2"/><S d="1000" r="-1"/>`, timescale 1000, period `PT10S` → `$Time$` values `0,2000,4000,6000,7000,8000,9000` (7 pieces).
  - Review Focus 1: SegmentTemplate `duration=2`, period `PT7200S` → `segments.length === 3601` (init + 3600) in under 200 ms.
  - Review Focus 2: period without `@duration`, `mediaPresentationDuration="PT10S"`, timeline last `S` with `r="-1"` → pieces stop at 10 s.
  - SegmentList with `Initialization range="0-799"` and two `SegmentURL mediaRange` → byteRanges `{0,800}`, `{800,1000}`, `{1800,1000}` on the BaseURL.
  - SegmentBase → `{wholeFile: true, segments: [{url: <BaseURL>}]}`.
  - `splitRanges('u', 9 * 2**20)` → 3 ranges, last `{offset: 8*2**20, length: 2**20}`.
  - Bad key → throws `/Unknown DASH quality/`.
- [ ] **Step 2: Run** `node --test test/mpd-parser.test.js` — Expected: new tests FAIL (`mpdSegments` not a function).
- [ ] **Step 3: Implement** `mpdSegments` and `splitRanges`. Template identifiers: `$RepresentationID$ $Number$ $Time$ $Bandwidth$ $$`, width format `%0Nd`. Segment info inherits Period → AdaptationSet → Representation, attribute by attribute. Untimed count: `ceil(periodDuration * timescale / duration)`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(dash): segment lists for SegmentTemplate, SegmentTimeline, SegmentList, SegmentBase`

---

### Task 3: Probe `.mpd` captures in the service worker

**Files:**
- Create: `background/dash-probe.js`
- Modify: `background/service_worker.js` (`addCapture` probe trigger, `probe()`, `forceDetect` re-probe)
- Test: `test/dash-probe.test.js`

**Interfaces:**
- Consumes: `parseMpd` (Task 1).
- Produces: `export async function probeDash(url: string, fetchImpl = fetch): Promise<DashInfo>` — never throws; `{ok:false}` on HTTP error or parse error; else `{ok:true, kind:'dash', duration, live, encrypted, video, audio, hosts}` (from `parseMpd`). Fetch uses `{credentials:'omit'}`.
- SW: `probe(url, tabId, force)` calls `probeDash` when the capture's kind is `'dash'`, else `probeHls`; same `hlsInfo` cache and `hls:<url>` session key. After an ok DASH probe, `referers.ensure('https://' + host + '/', pageUrl)` for each `hosts` entry (pageUrl from the capture). `addCapture` probes `stored.kind === 'dash' && !stored.extractor`. `forceDetect` re-probes failed `'dash'` captures too.

- [ ] **Step 1: Write the failing tests** with a fake `fetchImpl` returning `{ok, status, text: async () => body}`:
  - MPD body → `ok:true, kind:'dash'`, `video.length` from the manifest, `hosts` array.
  - Review Focus 3: JSON body `'{"cdns":{}}'` → `{ok:false}`; HTML body `'<html>…'` → `{ok:false}`; `ok:false, status:404` → `{ok:false}`; fetch rejecting → `{ok:false}`.
- [ ] **Step 2: Run** `node --test test/dash-probe.test.js` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `probeDash`; wire the SW as in Interfaces (probe trigger needs the stored capture's `kind` and `pageUrl`: pass them in, `probe(url, tabId, force, kind, pageUrl)`).
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(dash): probe .mpd captures; Referer rules for their segment hosts`

---

### Task 4: DASH cards and options

**Files:**
- Modify: `background/sources.js` (dash branch of `buildSources`, `LOCK_HINTS`, `mp3Base`, `mp3Options`), `background/service_worker.js` (`getTabState` passes `language: navigator.language`)
- Test: `test/sources.test.js`

**Interfaces:**
- Consumes: DashInfo (Task 3) via `ctx.hls[url]` (same map as HLS); new `ctx.language` (string, may be absent).
- Produces: DASH options `{id: hash('o:dash:' + url + '|' + (dashVideo||'') + '|' + (dashAudio||'')), group, container: 'MP4'|'M4A'|'WEBM'|'MKV', width, height, fps, codecs, bitrateKbps, sizeBytes, sizeIsEstimate: true, dashUrl, dashVideo: string|null, dashAudio: string|null}`; MP3 options from a DASH base carry `dashUrl`, `dashVideo: null`, `dashAudio` (the base's audio key), `hlsVariantUrl: null`, `url: null`.
  - `av` rows: one per video rep, paired with the default set's best rep (same family first). No audio at all → `group: 'video'`.
  - `audio` rows: one per audio set (best bandwidth rep), container `M4A` (mp4 family) or `WEBM`.
  - Container per row from the families of its tracks (Global Constraints). A rep whose codecs fit no rule is skipped.
  - `mp3Base` for DASH: the audio row whose `dashAudio` equals the default `av` row's `dashAudio`.
  - Extractor captures of kind `'dash'` stay dropped by the extractor branch (no change).

- [ ] **Step 1: Write the failing tests** (helper `dashInfo(o)` building a DashInfo; reps with keys `0/0/0`…):
  - two mp4 video reps (360, 720, avc1) + one AAC audio → `av` heights `[360, 720]` each with that `dashAudio`, one `M4A` audio row, MP3 rows with `dashAudio` set, `container 'MP4'`, default height 720 (settings quality 1080).
  - no audio sets → video rows `group 'video'`, no MP3 rows.
  - default audio: sets `[{lang:'de'}, {lang:'en'}]` with `ctx.language 'en-GB'` → `av` rows use the `en` key; add `role:'main'` on `de` → `de` wins; neither → first set.
  - within a set: `opus` webm rep and `mp4a` mp4 rep; mp4 video → pairs `mp4a`; webm vp9 video → pairs opus, `container 'WEBM'`.
  - Review Focus 4: mp4 avc video + only an Opus `audio/webm` set → `av` row `container 'MKV'`, audio row `container 'WEBM'`, no `M4A`/`MP4` rows.
  - `encrypted` → `locked.reason === 'drm'` and the hint text; `live` → `'live'`; no info → `probing`; `{ok:false}` → `probeFailed`.
  - extractor capture `{kind:'dash', extractor:true, source:'vimeo'}` alone → `sources.length === 0`.
- [ ] **Step 2: Run** `node --test test/sources.test.js` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** in `sources.js`; add `language: navigator.language` to the `buildSources` ctx in the SW.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(dash): cards list DASH qualities, audio-only, MP3; DRM and live locked`

---

### Task 5: Download DASH qualities

**Files:**
- Create: `offscreen/job-output.js`
- Modify: `background/downloads.js` (`kindOf`, `usesFfmpeg`), `background/service_worker.js` (`offscreen.start` message, remove `DASH not supported yet` throw in `startDownload`), `offscreen/offscreen.js` (`hls.download` handler, `runJob`)
- Test: `test/downloads.test.js`, `test/job-output.test.js`

**Interfaces:**
- Consumes: `mpdSegments`, `splitRanges` (Task 2); DASH option fields (Task 4).
- Produces:
  - `kindOf(option)`: `option.dashUrl` → `'dash'` (checked first); `usesFfmpeg` true for `'hls' | 'convert' | 'dash'`.
  - SW `offscreen.start(job)` adds `dashUrl, dashVideo, dashAudio, container` (all `?? null`) to the existing `hls.download` message; HLS fields unchanged.
  - `export function outputFor({tag: string, audioOnly: boolean, mp3: object|null, container: string|null, dash: boolean}): {file: string, type: string, adtsToAsc: boolean}` — MP3 → `_out.mp3`/`audio/mpeg`; audio-only `WEBM` → `_out.webm`/`audio/webm`; audio-only else `_out.m4a`/`audio/mp4`; `WEBM` → `_out.webm`/`video/webm`; `MKV` → `_out.mkv`/`video/x-matroska`; else `_out.mp4`/`video/mp4`. `adtsToAsc` true only when `!dash && !mp3`.
  - Offscreen `runJob(requestId, videoUrl, audioUrl, concurrency, signal, mode, mp3, dash = null)` where `dash = {url, video, audio, container}`: each track's segments come from `fetchBytes(dash.url)` + `mpdSegments`; `wholeFile` → size from a `Range: bytes=0-0` request's `Content-Range` total → `splitRanges`, else the single piece. Tracks: mode `'av'` → video key, plus audio key when set; mode `'audio'` (M4A/WEBM rows, MP3) → audio key. Output name/type/bsf from `outputFor`.

- [ ] **Step 1: Write the failing tests:**
  - `downloads.test.js`: option `{dashUrl, dashVideo:'0/0/1', dashAudio:'0/1/0', container:'MP4'}` → job `kind 'dash'`, started through `offscreen.start`; a DASH MP3 option (`mp3Kbps: 192, dashUrl`) → `kind 'dash'`; two queued DASH/HLS jobs run one at a time.
  - `job-output.test.js`: the six `outputFor` cases above; Review Focus 5: `{dash:false, mp3:null, audioOnly:false, container:null}` → `_out.mp4`, `adtsToAsc: true`; `{dash:true, container:'MKV'}` → `_out.mkv`, `adtsToAsc: false`.
- [ ] **Step 2: Run** `node --test test/downloads.test.js test/job-output.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(dash): download DASH qualities through the offscreen ffmpeg job`

---

### Task 6: Popup, e2e, docs

**Files:**
- Modify: `popup/card.js` (remove the `source.kind === 'dash'` branch), `test/e2e/fixture.cjs` (`DIR` → `vdl-e2e-fixture-v5`; DASH stream + `dash.html`; types `.mpd: application/dash+xml`, `.m4s: video/iso.segment`), `test/e2e/run.cjs` (case 12), `README.md` (feature matrix DASH row, usage, Privacy: `.mpd` manifests are read to list qualities), `docs/BACKLOG.md` (remove the DASH item)

**Interfaces:**
- Consumes: Tasks 1–5.
- Fixture: ffmpeg from the 30 s test source: `-map 0:v -map 0:v -map 1:a`, `-s:v:0 640x360 -s:v:1 1280x720`, `libx264`, `aac`, `-f dash -seg_duration 2 -use_template 1 -use_timeline 1 -adaptation_sets "id=0,streams=v id=1,streams=a"`, output `stream.mpd` in `DIR` (flat; the server serves basenames). `dash.html` fetches `stream.mpd` and sets its title to `E2E Dash loaded`.

- [ ] **Step 1: Write case 12** `12. DASH: qualities listed, MP4 with video + audio, MP3`: open `dash.html` and the popup; wait for `.card:has(.badge.dash) .split .main`; listbox rows match `/360/` and `/720/`; Get → `Downloaded`; newest file has ffprobe streams `video` and `audio`; pick `MP3 · 192 kbps` → Get → ffprobe codec `mp3` (reuse case 9's check pattern).
- [ ] **Step 2: Run** `npm run e2e` with the card.js branch still present — Expected: case 12 FAILS (Get disabled). Record.
- [ ] **Step 3: Remove** the card.js branch; update README and BACKLOG.
- [ ] **Step 4: Run** `npm test` and `npm run e2e` — Expected: all unit tests pass; e2e 13/13.
- [ ] **Step 5: Commit** `feat(dash): DASH cards download in the popup; e2e; docs`
