# Popup Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the per-capture popup with source cards (thumbnail, quality listbox, split Download button), a background download queue, Settings, History and "No video?" views.

**Architecture:** Raw captures stay in the service worker (SW). A pure `sources.js` turns them into cards, and `downloads.js` owns a persisted job queue (direct files via `chrome.downloads`, HLS via the existing offscreen flow). The popup is plain ES modules. It subscribes over one `ui` port, renders a snapshot, and applies pushed patches.

**Tech Stack:** Chromium MV3 (min 111), plain JS ES modules, no build step. Tests: `node --test`. E2E: `playwright-core` (devDependency) + locally installed Playwright Chromium + `ffmpeg` on PATH.

**Spec:** `docs/superpowers/specs/2026-12-12-popup-redesign-design.md` (approved 2026-12-12). Executors read both.

## Global Constraints

- No build step, and no npm *runtime* dependencies. Only `playwright-core` may be added, as a devDependency.
- `manifest.json`: add permission `notifications` and no other permission. `version` becomes `0.2.0`. `minimum_chrome_version` stays `111`.
- Data leaves the browser only to the video's own hosts. No telemetry.
- Ciphered formats are never Options. A source whose formats are all locked renders as a locked card with no Download button.
- The default selection is never a `video`-group (silent) Option when an `av` Option exists.
- Only the Cancel action stops a job. These never cancel one: page navigation, SPA navigation, 🗑, ✕, closing the tab.
- At most one HLS job is in `running`/`muxing` at a time. Total `running`+`muxing` ≤ `settings.maxConcurrent` (1–6, default 3).
- Junk = known duration < 20 s, or known/estimated size < 500 KB, or an HLS probe that failed / has 0 segments. Exempt: `fmt` sources, locked sources, and the main-video match (same URL, or duration within ±2 s).
- History cap is 200 entries, in `chrome.storage.local` only.
- Visual design follows the approved mockups in `.superpowers/brainstorm/721-1797053529/content/` (`card-layout.html` option A, `menus.html`, `settings-history.html`), with the current navy palette.

## Review Focus

1. **SW restarted mid-download while the popup is open.** The popup must reconnect its port and show the same jobs. The queue must rebuild itself from `storage.session`. *(Task 5 rehydrate test; Task 7 reconnect test)*
2. **Media playlist captured before its master.** The variant card must fold into the master card when the master arrives, not leave two cards. *(Task 2 test `folds media playlist into later master`)*
3. **A YouTube video with some formats ciphered and some clear.** It is not locked. Only the clear formats are listed. *(Task 2 test `mixed ciphered and clear`)*
4. **Rename to an empty name, an illegal name, or one with an extension.** Empty falls back to the derived title, illegal characters are sanitized, and the extension is added exactly once. *(Task 2 test `effectiveFilename`)*
5. **Settings changed while the popup is open.** A new preferred quality or the hide-junk toggle re-picks defaults and re-filters at once. *(Task 6 test `settings change pushes sourcesChanged`)*

---

### Task 0: Baseline branch

- [ ] **Step 1:** `git switch -c popup-redesign`. Commit the current uncommitted REVIEW/FIX-PLAN work as one baseline commit: `chore: review fixes baseline (FIX-PLAN steps 1-9, CSS hidden fix, 20 Mbps prompt)`. Also commit the spec and this plan, and `.gitignore` (which now ignores `.superpowers/`).
- [ ] **Step 2:** `npm test` → all 25 pass.

---

### Task 1: Settings module

**Files:**
- Create: `background/settings.js`
- Test: `test/settings.test.js`

**Interfaces:**
- Produces:
  - `DEFAULT_SETTINGS` = `{ folder:'', saveAs:false, notify:true, maxConcurrent:3, chunks:4, quality:'1080', sort:'smart', hideJunk:true, keepHistory:true, showFinished:true }`
  - `normalizeSettings(raw: object): Settings` — pure. Clamps, fills defaults, migrates the legacy keys.
  - `loadSettings(): Promise<Settings>`
  - `saveSettings(s: Settings): Promise<void>` — key `settings` in `chrome.storage.local`.
  - `onSettingsChanged(cb)`

- [ ] **Step 1: Failing tests** in `test/settings.test.js`:
  - `normalizeSettings({})` deep-equals `DEFAULT_SETTINGS`.
  - **Legacy migration:**
    - `normalizeSettings({ folder:'Vids', concurrency:6, saveAs:true })` gives `folder:'Vids'`, `chunks:6`, `saveAs:true`.
    - Legacy `concurrency` maps to `chunks`.
    - A nested `settings` object takes precedence over legacy top-level keys.
  - **Clamping:**
    - `maxConcurrent: 0` → 1, `maxConcurrent: 9` → 6.
    - `chunks` is clamped to 1–16.
    - `quality:'4k'` → `'1080'`; allowed values are `'highest'|'1080'|'720'|'480'`.
    - `sort:'x'` → `'smart'`; allowed values are `'smart'|'newest'|'oldest'`.
- [ ] **Step 2:** `node --test test/settings.test.js` → FAIL (module missing).
- [ ] **Step 3:** Implement. `loadSettings` reads `['settings','folder','concurrency','saveAs']` and returns `normalizeSettings({...legacy, ...stored.settings})`. On first load it writes the normalized `settings` and removes the legacy keys.
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit `feat(settings): normalized settings object with legacy migration`.

---

### Task 2: Source builder (pure)

**Files:**
- Create: `background/sources.js`
- Test: `test/sources.test.js`

**Interfaces:**
- **Consumes:**
  - `dedupKey` from `background/media-utils.js`.
  - `inferFilename` logic: move `sanitizeFilename`/`sanitizeFolder`/`joinDownloadPath`/`inferFilename` into the ES module `background/filename-core.js` (exports). Delete `popup/filename.js` (the popup becomes ES modules in Task 7). Switch `test/filename.test.js` from the `vm` loader to `import` from `../background/filename-core.js`; its assertions stay unchanged.
- **Capture fields (from Task 3), all optional:**
  - `videoId`, `thumbnail`, `duration`, `width`, `height`, `bitrateKbps`, `container`, `group` (`'av'|'video'|'audio'`), `ciphered: boolean`.
- **Produces:**
  - `buildSources(captures: Capture[], ctx: { settings, hls: Record<url, HlsInfo>, mainVideo: {src, duration}|null, renames: Record<sourceId,string>, hidden: Set<sourceId>, pageTitle }) → { sources: Source[], hiddenCount: number }`
  - `HlsInfo` = `{ ok, kind:'master'|'media', variants?: [{url, width, height, bandwidth, audioUrl, hasAudio}], audioOnly?: [{url, name}], duration, encrypted, live, segments }`
  - `cleanTitle(s: string): string`
  - `pickDefault(options: Option[], quality): string|null` — returns an option id.
  - `sortSources(sources, mode, mainVideo): Source[]`
  - `isJunk(source, mainVideo): boolean`
  - `effectiveFilename(source, option, mode:'av'|'audio'): string`
- **Source and Option shapes:** exactly as in the spec's Data model. `Source.locked` is `null | {reason, hint}`. `Source.id` is a stable string hash (FNV-1a hex) of the grouping key:
  - `fmt:<site>:<videoId>`
  - `hls:<masterUrlDedupKey>`
  - `file:<dedupKey>`
  - `dash:<dedupKey>`

- [ ] **Step 1: Failing tests** (`test/sources.test.js`), one `test()` each:
  - **`groups extractor formats by videoId`:** 3 `fmt` captures with the same videoId → 1 source, 3 options. Groups follow `group`.
  - **`mixed ciphered and clear`:** 2 clear + 3 `ciphered:true` → not locked, 2 options.
  - **`all ciphered → locked`:** `locked.reason === 'ciphered'`, `options.length === 0`.
  - **`master with variants and separate audio`:** `HlsInfo` with 2 variants that have `audioUrl` → both options in group `av`, with `hlsAudioUrl` set. `audioOnly` entries → group `audio`.
  - **`folds media playlist into later master`:** a media capture first, then a master whose variants include that URL → 1 source.
  - **`encrypted and live hls locked`:** reasons `'encrypted-hls'` and `'live'`.
  - **`dedups dom and network file`:** the same `dedupKey` → 1 `file` source.
  - **`junk filter`:**
    - a 5 s file and a 300 KB file are hidden; `hiddenCount === 2`.
    - an `fmt` source of 15 s is not hidden.
    - a file matching `mainVideo.duration` ±2 s is not hidden.
    - `hideJunk:false` hides nothing.
  - **`user-hidden sources`:** an id in `ctx.hidden` is excluded and counted in `hiddenCount`.
  - **`cleanTitle`:**
    - `'(6354) I Built X - YouTube'` → `'I Built X'`.
    - `'Clip | Vimeo'` → `'Clip'`, `'Clip on Vimeo'` → `'Clip'`.
    - Emoji and non-Latin text are kept unchanged.
  - **`pickDefault`:**
    - `av` heights [360, 720, 1440] with `'1080'` → 720.
    - With `'480'` and only [720, 1080] → 720.
    - With `'highest'` → 1440.
    - With no `av` and `video` heights [1080, 480] → 1080, and the source gets `noSound:true`.
  - **`sortSources smart`:**
    - `fmt` sources come first.
    - Next is the closest duration to `mainVideo` (a 600 s source beats a 30 s one when main = 598).
    - Then larger size, then newer.
    - `'newest'` and `'oldest'` sort by `foundAt`.
  - **`effectiveFilename`:**
    - rename `''` → the cleaned title plus `.mp4`.
    - rename `'a/b:c'` → `'a_b_c.mp4'`.
    - rename `'clip.mp4'` → `'clip.mp4'`, not `.mp4.mp4`.
    - `mode:'audio'` → `.m4a`.
  - **`size estimate`:** an HLS option with bandwidth 4 Mbps and duration 100 s → `sizeBytes 50_000_000`, `sizeIsEstimate true`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Notes:
  - Group extractor captures by `videoId || pageUrl`.
  - A media playlist URL that appears in any master's `variants[].url` is skipped.
  - Size uses `contentLength`, or else `bitrateKbps*1000*duration/8`, or else `bandwidth*duration/8`.
- [ ] **Step 4:** Run → PASS. `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(sources): group captures into cards with junk filter, titles, quality pick, sort`.

---

### Task 3: Capture enrichment in content scripts

**Files:**
- Modify:
  - `content/youtube-main.js`
  - `content/youtube.js`
  - `content/vimeo.js`
  - `content/content.js`
  - `background/service_worker.js` (the `addCapture` entry passes the new fields through; add a `pageMeta` handler)

**Interfaces:**
- **Produces** these capture fields (Task 2 consumes them):
  - **YouTube:**
    - `videoId`
    - `thumbnail`: the `videoDetails.thumbnail.thumbnails` entry closest to 320 px wide
    - `duration` = `+lengthSeconds`
    - per format: `width`, `height`, `bitrateKbps = round(bitrate/1000)`, `container` (from the mimeType: `video/mp4` → `MP4`, `video/webm` → `WEBM`, `audio/mp4` → `M4A`, `audio/webm` → `WEBM`), `group` (`formats[]` → `av`; adaptive video → `video`; `audio/*` → `audio`).
    - Ciphered formats are sent as `{ciphered:true, videoId, …}`. This replaces today's `youtube://ciphered/...` kind.
  - **Vimeo:** `videoId` = `config.video.id`, `thumbnail` = `config.video.thumbs['640']` or the closest one, `duration` = `config.video.duration`. Progressive formats get `width`/`height`, `group:'av'`, `container:'MP4'`.
  - **content.js:**
    - Adds `thumbnail` to each DOM capture: the video `poster`, else `og:image`, else `twitter:image`.
    - Adds `duration` once `loadedmetadata` fires; it re-sends the capture, and the SW merges the fields.
    - Sends `{type:'pageMeta', mainVideo:{src, duration}}` for the largest visible `<video>` (by its `getBoundingClientRect` area) when that changes.
  - All content scripts answer `chrome.runtime.onMessage` `{type:'vdl.rescan'}`:
    - content.js runs `scanDom()`;
    - youtube.js and vimeo.js post their `-req` bridge message.
- **SW:**
  - `addCapture` merges new optional fields into an existing deduped entry. Existing fields win, except that `duration`, `thumbnail` and `width` fill in where they were null.
  - It stores `pageMeta` per tab in a `pageMetaMap` that is persisted in session storage under the key `meta:<tabId>`. It also stores `favicon` (`tab.favIconUrl`, from the existing `chrome.tabs.get` call) and `pageTitle` there. Task 2's `ctx` reads both: the card's site icon is `favicon`, falling back to a neutral glyph.

- [ ] **Step 1: Failing test** `test/capture-merge.test.js`, for the pure helper `mergeCapture(existing, incoming)`, which moves into `background/media-utils.js`:
  - Null fields get filled.
  - Existing non-null fields are kept.
  - `kind` upgrades follow the existing `upgradedKind`.
- [ ] **Step 2:** FAIL → implement `mergeCapture` → PASS.
- [ ] **Step 3:** Content-script changes, as listed above. `node --check` every content file.
- [ ] **Step 4:** Commit `feat(capture): thumbnails, durations, format metadata, main-video meta, rescan`.

---

### Task 4: HLS probing in the SW + audio-only mode in offscreen

**Files:**
- Create: `background/hls-probe.js`
- Modify:
  - `offscreen/m3u8-parser.js`: the master result gains `audioOnly: [{url, name}]` for `EXT-X-MEDIA TYPE=AUDIO` URIs. The media result gains `live: !hasEndList`. Each variant gains `width`, `height` and `hasAudio` (CODECS contains `mp4a`/`ac-3`/`ec-3`, or `audioUrl` is set, or there are no CODECS).
  - `offscreen/offscreen.js`: `hls.download` accepts `mode:'av'|'audio'`.
- Test: `test/hls-probe.test.js`, plus extending `test/m3u8-parser.test.js`.

**Interfaces:**
- Produces `probeHls(url: string, fetchImpl = fetch): Promise<HlsInfo>` (shape in Task 2). For a master, it fetches `variants[0].url` once to get `duration`/`encrypted`/`live`. It never throws: on failure it returns `{ok:false}`.
- **Offscreen `runJob` audio mode:**
  - Use the variant's `audioPlaylistUrl` alone if present, else the variant.
  - The ffmpeg args are `-i concat:… -vn -c:a copy <tag>_out.m4a`.
  - The blob type is `audio/mp4`.

- [ ] **Step 1: Failing tests:**
  - **parser:** `live` is true without `#EXT-X-ENDLIST`. `audioOnly` is listed. `hasAudio` is false for `CODECS="avc1.4d401f"` with no AUDIO group.
  - **probe:**
    - a mocked master + media → `duration` equals the sum of EXTINF;
    - a 403 → `{ok:false}`;
    - an AES key → `encrypted:true`.
- [ ] **Step 2:** FAIL → implement → PASS.
- [ ] **Step 3:** Commit `feat(hls): SW-side probe, live/audio-only detection, offscreen audio-only mode`.

---

### Task 5: Download queue + history + notifications

**Files:**
- Create: `background/downloads.js`
- Test: `test/downloads.test.js`
- Modify: `background/service_worker.js` — remove `onJobFinished`, `putJob`/`getJob`/`listJobs`/`dropJob`, and the `hls.start` / `hls.cancel` handlers. Their behaviour moves into the queue.

**Interfaces:**
- **Produces** `createQueue(deps) → Queue`. `deps` = `{ storage /* {get,set,remove} like chrome.storage.session */, local /* chrome.storage.local-like */, downloads /* {download, search, show} */, notify /* (title,msg,downloadId)=>void */, offscreen /* {start(job), cancel(jobId), revoke(blobUrl)} */, getSettings, onChange /* (job)=>void */ }`.
- **`Queue` methods:**
  - `enqueue(req: {sourceId, tabId, option, mode, filename, saveAs, meta:{name, thumbnail, site}}): Promise<Job>`
  - `cancel(jobId)`
  - `listActive(): Promise<Job[]>`
  - `handleDownloadChanged(delta)`
  - `handleHlsProgress(msg)`
  - `handleHlsFinished(msg)`
  - `pollDirect()` — called every 1000 ms while any direct job is running.
  - `rehydrate()` — called at SW start.
  - `getHistory()`, `clearHistory()`, `retry(historyId)`
- **Job:** the spec's job record plus `kind:'direct'|'hls'` and `meta`. Stored as `job:<id>` in session storage. History is stored in `chrome.storage.local` under `history`, newest first, capped at 200, and skipped when `keepHistory` is false.
- **States:** `queued → running → muxing → saving → done|failed|cancelled`.
  - HLS jobs wait in `queued` while another HLS job is `running`/`muxing`. The popup labels that state "Waiting…".
  - A job leaves the active set on `done`/`failed`/`cancelled`. Its history entry has `request` = the enqueue `req`.

- [ ] **Step 1: Failing tests** with in-memory fakes:
  - **`respects maxConcurrent`:** max 2, 3 direct jobs → 2 `running`, 1 `queued`. When one download completes, the third starts.
  - **`one hls at a time`:** 2 HLS jobs → 1 running, 1 queued, even with max 3.
  - **`direct job lifecycle`:** download → `onChanged` complete → `done`. A history entry is added, and `notify` is called once if `settings.notify`.
  - **`hls lifecycle`:** `handleHlsProgress` updates progress. `handleHlsFinished{ok}` → `saving` → `downloads.download` with the `blobUrl` → completion → `offscreen.revoke(blobUrl)` → `done`.
  - **`cancel`:**
    - Cancelling a queued job → `cancelled`, and it never starts.
    - Cancelling a running HLS job → `offscreen.cancel` is called.
    - The `hls.finished` that arrives after a cancel is ignored and its blob is revoked.
  - **`history cap 200`** and **`keepHistory false`** → nothing is written.
  - **`retry`** re-enqueues the stored `request`.
  - **`rehydrate`:** jobs in storage are restored. A `running` direct job is re-polled. A `queued` job starts if a slot is free.
- [ ] **Step 2:** FAIL → implement → PASS.
- [ ] **Step 3:** Commit `feat(downloads): persisted job queue with concurrency, HLS sub-queue, history, notifications`.

---

### Task 6: SW wiring — `ui` port, requests, manifest

**Files:**
- Modify: `background/service_worker.js`, `manifest.json`
- Test: `test/ui-hub.test.js`, for the pure-ish `background/ui-hub.js`

**Interfaces:**
- **Create `background/ui-hub.js`:** `createHub({ getTabState(tabId) → {sources, hiddenCount}, listJobs() }) → { subscribe(port, tabId), tabChanged(tabId), jobChanged(job), settingsChanged() }`.
  - `tabChanged` is debounced 150 ms per tab.
  - A port receives `{type:'snapshot', sources, jobs, hiddenCount}`, then `{type:'sourcesChanged', sources, hiddenCount}` and `{type:'jobChanged', job}`.
- **Requests (`sendMessage`), each answered `{ok, …}`:**
  - `download {tabId, sourceId, optionId, mode, saveAs?}`
  - `cancel {jobId}`
  - `rename {tabId, sourceId, name}`
  - `hideSource {tabId, sourceId}`
  - `revealHidden {tabId}`
  - `forceDetect {tabId}`
  - `clearList {tabId}`
  - `openFolder`
  - `showFile {downloadId}`
  - `retry {historyId}`
  - `getHistory`
  - `clearHistory`
  - `getSettings`
  - `saveSettings {settings}`
- **`forceDetect`:**
  1. `chrome.tabs.sendMessage(tabId, {type:'vdl.rescan'})` to all frames via `chrome.webNavigation.getAllFrames`.
  2. Re-probe the tab's HLS captures whose `HlsInfo.ok === false`.
- **Badge:** count = visible sources. Amber when every visible source is locked.
- **`download` with `mode:'audio'`:**
  - On an `fmt` source, ignore `optionId` and enqueue the highest-bitrate `audio` Option as a direct job.
  - On an `hls` source, enqueue an HLS job with `mode:'audio'`.
  - On a `file` source, return `{ok:false, error:'needs a stream with separate audio'}`.
- **HLS chunks:** HLS jobs pass `settings.chunks` as the offscreen `concurrency`.
- **Notifications:** `chrome.notifications.onClicked` maps the notification id (= `job.id`) → `chrome.downloads.show(job.downloadId)`.
- **`manifest.json`:** `notifications` permission, version `0.2.0`.
- **Per-tab state persisted in session storage:**
  - `renames:<tabId>`
  - `hidden:<tabId>`
  - `hls:<url>` (the `HlsInfo` cache)

  `clearTab`/navigation clears captures, renames, hidden and meta, but never jobs.

- [ ] **Step 1: Failing tests (hub with fake ports):**
  - Subscribe → one snapshot.
  - 3 rapid `tabChanged` calls → 1 `sourcesChanged` after 150 ms (use fake timers via `node:test` `mock.timers`).
  - `jobChanged` goes to every subscribed port, whatever its tab.
  - **`settings change pushes sourcesChanged`:** `settingsChanged()` → a `sourcesChanged` for every subscribed tab.
  - A disconnected port is dropped without throwing.
- [ ] **Step 2:** FAIL → implement hub → PASS.
- [ ] **Step 3:** Wire the SW: on capture, probe result, rename, hide or meta → `hub.tabChanged`; on queue `onChange` → `hub.jobChanged`; on `onSettingsChanged` → `hub.settingsChanged`. Then `node --check` and `npm test`.
- [ ] **Step 4:** Commit `feat(sw): ui port hub, request routing, force detect, source badge, v0.2.0`.

---

### Task 7: Popup shell, cards, listbox, menu, downloads strip

**Files:**
- Replace: `popup/popup.html`, `popup/popup.css`
- Delete: `popup/popup.js`
- Create:
  - `popup/main.js` (`<script type="module">`)
  - `popup/card.js`
  - `popup/listbox.js`
  - `popup/menu.js`
  - `popup/strip.js`
  - `popup/format.js` (humanSize, option label `MP4 · 1920×1080`, duration `22:47`)
- Test: `test/popup-format.test.js`; keep `test/popup-css.test.js`, since the `[hidden]` rule stays.

**Interfaces:**
- **Consumes:** the Task 6 port messages and requests.
- **main.js:**
  - **Connection:** `connect()` opens the `ui` port and subscribes with the active tab id. On `onDisconnect` it reconnects after 300 ms, then up to 5 tries with doubling delay.
  - **State:** `state = {sources, jobs, hiddenCount}`.
  - **Render:** `render()` re-renders keyed by source id, preserving any open listbox, menu or rename field.
- **card.js:** `renderCard(source, job|null, actions) → HTMLElement`.
  - **States:**
    - idle
    - locked ("🔒 Locked by the site · Why?", which expands the reason text from the spec)
    - confirm (HLS option > 20 Mbps: "≈ 2.1 GB — continue?" with Continue/Cancel)
    - queued/waiting
    - running (progress bar + text)
    - muxing
    - saving
    - done ("✓ Downloaded · Show", only if `settings.showFinished`)
    - failed (error + Retry)
    - dash (the badge DASH; Download disabled with the tooltip "DASH not supported yet")
    - no-sound tag when `source.noSound`
  - **Rename:** ✎ toggles an inline input. Enter sends `rename`, Esc cancels.
  - **Details:** the area lists container, codec, resolution, bitrate, size, source, and the URL with Copy.
- **listbox.js:** `openListbox(anchor, options, selectedId, onPick)`.
  - Groups, in order: "Video + audio" / "Video only — no sound" / "Audio only". Groups with no options are left out.
  - Each row shows `label` on the left and the size on the right, prefixed `≈ ` when it is an estimate.
  - Keyboard: ↑/↓/Home/End/Enter/Esc, with `role="listbox"`/`option` and `aria-selected`.
- **menu.js:** `openMenu(anchor, items[{label, disabled, title, onClick} | 'sep'])`.
  - The card's items are Download · Download as… · Download audio only · sep · Copy URL · Details.
  - "Download audio only" is disabled for `file` sources, with the title "needs a stream with separate audio".
- **strip.js:** `renderStrip(jobs, visibleSourceIds)` shows active jobs whose `sourceId` isn't visible on this tab: thumbnail, name, progress, Cancel.
- **Footer:**
  - ⚙ opens Settings (Task 8).
  - "No video?" opens the panel (Task 8).
  - 🕘 opens History (Task 8).
  - 📁 sends `openFolder`.
  - 🗑 sends `clearList`.
  - The "N hidden" link appears when `hiddenCount > 0` and sends `revealHidden`.

- [ ] **Step 1: Failing tests** in `test/popup-format.test.js`:
  - `humanSize(1536) === '1.5 KB'`.
  - `optionLabel({container:'MP4', width:1920, height:1080}) === 'MP4 · 1920×1080'`.
  - `formatDuration(1367) === '22:47'` and `formatDuration(3725) === '1:02:05'`.
  - `sizeLabel({sizeBytes:410e6, sizeIsEstimate:true}) === '≈ 410 MB'`.
- [ ] **Step 2:** FAIL → implement `format.js` → PASS.
- [ ] **Step 3:** Build the popup modules and `popup.html`/`popup.css` to match the mockups.
- [ ] **Step 4:** `node --check popup/*.js`, `npm test`, then a manual load in Chromium via the Task 9 harness (`node test/e2e/run.cjs --smoke`, which opens the popup and screenshots it).
- [ ] **Step 5:** Commit `feat(popup): source cards, quality listbox, split menu, downloads strip`.

---

### Task 8: Settings, History, "No video?" views

**Files:**
- Create: `popup/settings.js`, `popup/history.js`, `popup/nodetect.js`
- Modify: `popup/main.js` (view switching), `popup/popup.html`, `popup/popup.css`

**Interfaces:**
- **Each module exports `mount(container, api)`**, where `api` = `{ send(type, payload) → Promise, back() }`.
- **settings.js:**
  - Renders the approved list.
  - Each control saves immediately via `saveSettings`.
  - The Subfolder field runs through `sanitizeFolder` on blur.
  - "Reset settings" sends `saveSettings{settings: DEFAULT_SETTINGS}` after a `confirm()`.
  - The version comes from `chrome.runtime.getManifest().version`.
- **history.js:**
  - Lists `getHistory`: thumbnail, name, ✓/✕, size · site · relative time (`2 min ago`, `1 h ago`, `yesterday`, else a date).
  - Show sends `showFile`; Retry sends `retry`; Clear sends `clearHistory`.
  - If `keepHistory` is false, it shows the empty state "History is off — turn it on in Settings."
- **nodetect.js:**
  - Shows the three tips from the spec.
  - "Force detection" sends `forceDetect` and shows "Rescanning…" for 1.5 s, then returns to the list.
  - **Auto-open:** main.js opens it when `sources.length === 0` (locked sources count as sources) after the first snapshot plus 1 s.

- [ ] **Step 1: Failing test** `test/popup-format.test.js` (extend): `relativeTime(now-90_000, now) === '1 min ago'`, `relativeTime(now-3*3600e3, now) === '3 h ago'`, `relativeTime(now-30*3600e3, now) === 'yesterday'`.
- [ ] **Step 2:** FAIL → implement `relativeTime` in `format.js` → PASS.
- [ ] **Step 3:** Build the three views. Then `node --check` and `npm test`.
- [ ] **Step 4:** Commit `feat(popup): settings, history and no-video views`.

---

### Task 9: E2E harness + docs

**Files:**
- Create:
  - `test/e2e/run.cjs`
  - `test/e2e/fixture.cjs` (builds the HLS fixture with `ffmpeg` into a temp dir and serves it on `127.0.0.1:8765`)
  - `test/e2e/README.md`
- Modify:
  - `package.json`: add the devDependency `playwright-core@^1.58`, and the script `"e2e": "node test/e2e/run.cjs"`.
  - `README.md`: feature matrix, Usage, Settings.
  - `REVIEW.md`: mark M4 as done.
- Source material to port: the scratchpad `driver/run.cjs` and `driver/ui.cjs` from the HLS debugging session. Its Chromium path is `%LOCALAPPDATA%/ms-playwright/chromium-1208/chrome-win64/chrome.exe`; take the newest `chromium-*` folder. The `tabs.query` override comes from `ui.cjs`.

**Cases** (each prints PASS/FAIL; the process exits 1 on any FAIL; it skips with exit 0 and a message if Chromium or ffmpeg is missing):

1. **Separate-audio master.**
   - **Card:** the HLS card shows, with the default option = the highest `av` ≤ 1080.
   - **Download:** clicking Download produces a file in the downloads dir, and `ffprobe` shows both a video and an audio stream.
2. **Popup closed mid-download.** Start a download, close the popup, and reopen it → its card shows progress or done, not idle.
3. **Clear during a download.** 🗑 while a download runs → the job appears in the Downloads strip and completes.
4. **Locked card.** A page whose fixture capture is sent as `{ciphered:true, videoId:'x'}` via `addCapture` from the popup context renders "🔒 Locked by the site".
5. **Junk filter.** A 5 s fixture clip is hidden, and "1 hidden" is shown.
6. **Force detection.** A `<video>` added after load without a src setter, plus a Force detection click → the card appears.

- [ ] **Step 1:** Port the fixture and harness, and implement the cases.
- [ ] **Step 2:** `npm i` then `npm run e2e` → all PASS.
- [ ] **Step 3:** Update the docs.
- [ ] **Step 4:** Commit `test(e2e): playwright harness for popup redesign; docs for v0.2.0`.
