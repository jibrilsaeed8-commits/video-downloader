# Popup redesign — design

Date: 2026-12-12 · Status: draft for approval (builder check done) · Version target: 0.2.0

## Why

The current popup shows one row per raw capture. On a YouTube page this means 4 identical "VID · dom" rows, two 6–7 KB HLS rows that aren't the video, and titles polluted with the tab's notification count ("(6354) …"). HLS downloads open a separate panel, and progress is lost when the popup closes. Jibril wants the popup to work like established browser video download managers (Video DownloadHelper was the reference): one clean card per downloadable source, a quality dropdown, a split Download button, and a settings page with the useful options. The look is our own (current navy theme), not a copy of VDH.

**Success:** open the popup on a video page → see one card per real source with a thumbnail and the right title. The dropdown already sits on the preferred quality with sound. One click downloads, progress shows on the card, and the download keeps going after the popup closes.

## Goals

1. Card list (layout **A**: thumbnail on the left), one card per source.
2. Quality dropdown grouped into **Video + audio** / **Video only — no sound** / **Audio only**. Locked (ciphered) formats are not listed. If *every* format of a source is locked, the card still shows (see Locked sources).
3. Split Download button. The ▾ menu has: Download, Download as…, Download audio only, Copy URL, Details.
4. Rename (✎) a card's filename before downloading.
5. Footer: ⚙ Settings · "No video?" · 🕘 History · 📁 open downloads folder · 🗑 clear list.
6. "No video?" panel with tips and a **Force detection** button. It shows automatically when nothing is found.
7. Better detection: merge duplicate sources, hide junk, clean titles, thumbnails + duration + size, preselect preferred quality.
8. Settings page and History page, both inside the popup (← back).
9. Downloads (direct and HLS) run in the background with a queue. Progress shows on the card and survives closing and reopening the popup.

## Non-goals (this version)

- Merging YouTube video-only + audio-only streams into 720p/1080p with sound. **Deferred**, but the dropdown already lists those formats under "Video only — no sound" so the merge can slot in later.
- Extras: right-click menu, smartnaming, per-site "Always…" rules, MKV output, Report button.
- VDH's account/premium section, "Reload addon", private-browsing notice.
- DASH download (DASH sources still show, with the Download button disabled and the tooltip "DASH not supported yet").
- Translations.

## Anti-goals (failure even if it "works")

- The default selection is a silent (video-only) file when a format with sound exists.
- A download stops or is lost because the popup closed.
- Locked/DRM formats shown as if downloadable. A locked source shows as a locked card, never with a Download button.
- Anything sent to a server other than the video's own host. No telemetry.
- The popup feels slow. It must render from cached state immediately; thumbnails and probes fill in afterwards.

## Constraints

- Chromium MV3, `minimum_chrome_version` 111. Loaded unpacked. **No build step, no npm runtime dependencies** (chosen approach, below).
- The popup is ~380×600 px max and closes on blur, so anything long-running lives in the service worker (SW) or the offscreen document.
- The SW can be stopped by Chrome at any time. Long-lived state goes in `chrome.storage.session` (per browser session) or `chrome.storage.local` (settings, history).
- Existing pieces to reuse: `background/media-utils.js`, `offscreen/*` (HLS download + ffmpeg mux, `hls.finished` job flow, persisted `hlsjob:*` records), `popup/filename.js`, content scripts + MAIN-world bridges.
- New permission: `notifications` (for "notify when a download finishes"). No others.

## Approaches considered

1. **Plain JS ES modules, no build step** — *chosen.* Matches the current project, which loads unpacked with nothing to install. The cost is more hand-written DOM code.
2. Tiny UI library (Preact/Lit) vendored like ffmpeg — neater components and reactive updates, but adds a dependency used without its usual compile step.
3. Vite + React/Svelte build — nicest developer experience, but adds npm and a build output folder. Overkill for a 380px popup.

Under every option the SW owns the data model and the queue, because the popup closes whenever it loses focus.

## Design

### Data model (SW)

Raw **captures** (today's `MediaEntry`, unchanged) keep flowing into the per-tab `captureMap`. A new pure module, `background/sources.js`, turns a tab's captures into **sources**. A source is what one card shows:

```
Source {
  id            stable: hash of the grouping key
  kind          'fmt' (extractor formats) | 'hls' | 'file' | 'dash'
  locked        null | { reason: 'ciphered'|'encrypted-hls'|'live', hint }
                set when no Option is downloadable
  title         cleaned title (see Title cleanup)
  customName    user rename (null = derived)
  thumbnail     URL or null
  duration      seconds or null
  site          hostname of the page, for the site icon
  options       Option[]   (dropdown entries)
  defaultOption id of the preselected Option
  hidden        true when filtered as junk
  foundAt       earliest capture time (for sorting)
}
Option {
  id, group: 'av' | 'video' | 'audio',
  container ('MP4','WEBM','M4A','TS'…), width, height, bitrateKbps,
  sizeBytes, sizeIsEstimate,
  // how to fetch it:
  url | { hlsVariantUrl, hlsAudioUrl }
}
```

**Grouping rules**

| Captures | Become |
|---|---|
| Extractor entries (YouTube/Vimeo) for the same video id | one `fmt` source; each format = one Option. Ciphered formats are dropped (anti-goal). A Vimeo `hls` entry from the extractor joins as Options of the same source. |
| HLS master playlist | one `hls` source; each variant = one Option (`av` if it has audio in-stream or a separate audio rendition, `video` otherwise); audio-only renditions = `audio` Options |
| HLS media playlist that is a variant of a captured master | folded into that master's source (not its own card) |
| HLS media playlist alone | one `hls` source with one Option |
| Progressive URLs with the same `dedupKey` (DOM + network) | one `file` source; one Option |
| DASH | one `dash` source, not downloadable |
| Extractor source whose formats are all ciphered | one `fmt` source with `locked.reason = 'ciphered'`, no Options |
| HLS with `EXT-X-KEY` (AES-128) / live playlist without `#EXT-X-ENDLIST` | `hls` source with `locked.reason = 'encrypted-hls'` / `'live'` |

**Locked sources (Jibril's call).**
- **Shown as cards:** a locked source still shows the thumbnail, title and badge. The controls row is replaced by "🔒 Locked by the site · Why?".
- **"Why?"** expands an explanation:
  - **Ciphered (YouTube):** YouTube encrypts these streams. Command-line tools such as yt-dlp can still download them.
  - **Encrypted HLS:** the stream is encrypted and this extension can't decrypt it.
  - **Live:** live streams aren't supported yet.
- **Junk filter:** locked sources are exempt.
- **"No video?" panel:** locked sources count as visible, so the panel doesn't auto-open when the page has a locked video.
- **Toolbar badge:** amber when all of a tab's sources are locked (today's rule, applied to sources).

**HLS probing moves into the SW.** When an HLS capture arrives, the SW fetches the playlist with `fetch()` and parses it with the existing pure `offscreen/m3u8-parser.js`, which can be imported directly. This fills in variants, audio renditions and duration. For a media playlist, duration is the sum of its segments. For a master playlist, the first variant is fetched once to get the duration. The popup no longer probes.

**Junk filter** (setting "Hide tiny clips and ads", default on). A source is hidden when any of these is true:
- known duration < 20 s;
- known size < 500 KB (for `file`; for `hls`, an estimated size < 500 KB);
- the HLS playlist fetch failed or parsed with 0 segments.

Exempt from the filter: `fmt` sources, and any source matching the page's main `<video>`. Matching means the same URL, or a duration within ±2 s. This keeps YouTube Shorts and short social clips visible. *(builder's call)*

Hidden sources aren't deleted. A footer count "2 hidden" lets the user reveal them.

**Title cleanup:**
- Strip a leading notification counter: `^\(\d+\)\s*`.
- Strip trailing site suffixes: ` - YouTube`, ` | Vimeo`, ` on Vimeo`.
- Prefer the extractor's own title (`videoDetails.title`, Vimeo `video.title`) over the tab title.

**Thumbnail / duration / size sources:**
- **YouTube:** the bridge also posts `videoDetails.thumbnail.thumbnails` (use the ~320px one) and `lengthSeconds`. Format `contentLength` gives the size; otherwise estimate it as `bitrate × duration / 8`.
- **Vimeo:** `config.video.thumbs` (the "640" entry or the closest) and `config.video.duration`.
- **Generic pages:** `content.js` adds page meta to each capture it sends: the `<video poster>`, then `og:image`, then `twitter:image`. It also sends `video.duration` once `loadedmetadata` fires. Network captures get the tab's favicon as a fallback icon and no thumbnail. The card then shows a neutral placeholder with the site icon.
- **HLS size:** estimated as `BANDWIDTH × duration / 8`, marked ≈.

**Preferred quality** (setting: Highest / 1080p (default) / 720p / 480p):
- Choose among `av` Options: the largest height ≤ preferred.
- If none qualifies, take the smallest height above preferred.
- If there are no `av` Options, use `video` Options with the same rule, and the card shows a small "no sound" tag.
- "Highest" = the largest `av`.

**Sorting** (setting: Smart (default) / Newest / Oldest). Smart order:
1. `fmt` sources;
2. then sources whose duration is closest to the page's main `<video>` duration (reported by content.js);
3. then larger estimated size;
4. then newest.

### Download queue (SW)

A new module, `background/downloads.js`, owns every download, including direct files.

- **Job record** in `chrome.storage.session` (extends today's `hlsjob:*`):
  ```
  { id, sourceId, tabId, optionId, mode: 'av'|'audio',
    filename, saveAs, state, progress {done,total,bytes},
    downloadId, blobUrl, error }
  ```
  Job states are `queued → running → muxing → saving → done | failed | cancelled`.
- **Concurrency:**
  - The setting "Downloads at once" (1–6, default 3) caps jobs in the `running`/`muxing` states.
  - **Only one HLS job fetches or muxes at a time** (one shared ffmpeg worker and in-memory file system in the offscreen doc). Further HLS jobs wait in a sub-queue, and their card shows "Waiting…". Parallel HLS would need one ffmpeg instance per job and a memory cap, which is out of scope. *(builder's call)*
  - Queued jobs start as slots free up.
  - Direct files count as `running` until `chrome.downloads` reports complete or interrupted.
- **Direct file:** `chrome.downloads.download({url, filename, saveAs})`. Progress comes from `chrome.downloads.search` polling (every 1 s) while running.
- **HLS:** unchanged offscreen flow (`hls.download` → `hls.progress` → `hls.finished`), plus `mode: 'audio'`:
  - If the variant has a separate audio rendition, download only that playlist.
  - Otherwise download the variant.
  - In both cases ffmpeg runs with `-vn -c:a copy out.m4a`.
- **"Download audio only" for `fmt`:** picks the best `audio` Option (direct file). For `file` sources the menu item is disabled ("needs a stream with separate audio").
- **"Download as…":** the same job with `saveAs: true`, regardless of the setting.
- **Large stream confirmation:** HLS Options above 20 Mbps show an inline confirm on the card ("≈ 2.1 GB — continue?") instead of starting. This is today's behaviour, moved into the card.
- **Finish:**
  - If the setting is on, show a `chrome.notifications` notification: "Downloaded: <name>". Clicking it calls `chrome.downloads.show(downloadId)`.
  - Add a history entry.
  - Revoke the blob URL (existing flow).
- **Cancel** is available on the card while a job is queued or running. **Only Cancel stops a job** (Jibril's call). These do not cancel a job: page navigation, a YouTube SPA navigation, 🗑 clear list, ✕ hide card, or closing the tab. The job keeps running and ends up in History as usual.

### Popup ↔ SW protocol

The popup opens one port, `chrome.runtime.connect({name: 'ui'})`, and sends `{type:'subscribe', tabId}`. The SW replies with a full **snapshot** `{sources, jobs, hiddenCount}` and then pushes **patches**. `jobs` contains **all active jobs across all tabs**, not just this tab's. Each job carries a small copy of what its card needs (name, thumbnail, site), so it can be drawn without its source. The patches are:
- `sourcesChanged` (full sources list for that tab, debounced 150 ms);
- `jobChanged` (one job).

UI → SW requests are plain `sendMessage` calls:
- `download {sourceId, optionId, mode, saveAs?}`
- `cancel {jobId}`
- `rename {sourceId, name}`
- `forceDetect {tabId}`
- `clearList {tabId}`
- `revealHidden {tabId}`
- `openFolder`
- `showFile {downloadId}`
- `retry {historyId}`
- `clearHistory`

Today's per-request `hls-<id>` ports and the HLS panel go away. Reopening the popup gets the current job state from the snapshot. This also covers REVIEW.md M4.

### Popup UI (approved mockups)

Mockups: `.superpowers/brainstorm/721-1797053529/content/` (`card-layout.html` option A, `menus.html`, `settings-history.html`).

- **Card (A):**
  - **Thumbnail** 88×54 with a site icon in the bottom-left and the duration in the bottom-right.
  - **Badge:** FMT / HLS / FILE / DASH.
  - **Title:** at most 2 lines, with ✕ to hide the card.
  - **Controls:** ✎, the format+quality select, and the split button "⤓ Get | ▾".
  - **While a job runs:** the controls row becomes a progress bar plus text ("12/40 segments · 18 MB", "Muxing…", "Saving…"), and ⤓ becomes Cancel.
  - **When done:** "✓ Downloaded · Show".
- **Downloads strip (Jibril's call):**
  - **Where it shows:** a slim section at the top of the list, on any tab, whenever an active job (queued, waiting, running, muxing or saving) has no card on the current tab's list.
  - **Why a job ends up there:** its page navigated, the list was cleared, its card was hidden, it came from History → Retry, or it belongs to another tab.
  - **Each row:** a small thumbnail, the name, progress and Cancel.
  - **When finished:** the row disappears and the download is in History.
- **"Show finished downloads in the list" off:** a finished card goes back to its normal controls (no "✓ Downloaded" state).
- **Dropdown:** a custom listbox, not `<select>`, so it can have groups and right-aligned sizes. Rows look like `MP4 · 1920×1080 … ≈ 410 MB`. It is keyboard accessible (arrows, Enter, Esc).
- **▾ menu:** Download · Download as… · Download audio only · ─ · Copy URL · Details.
- **Details:** an inline expandable area under the card showing container, codec, resolution, bitrate, size, source (network/dom/extractor), and the full URL with Copy.
- **✎ rename:** an inline text field. Enter saves via `rename`, Esc cancels. The extension is kept and added automatically.
- **"No video?":** a panel replacing the list. It has 3 tips (play/skip ads; pick a quality in the site player; DRM can't be downloaded) and **Force detection**, which:
  1. calls `chrome.scripting.executeScript` in all frames to make content.js rescan;
  2. asks the YouTube/Vimeo bridges to re-post;
  3. re-probes failed HLS captures.

  The panel shows automatically when the tab has 0 visible sources (locked cards count as visible).
- **Settings** (exact list approved in the mockup), stored as one `settings` object in `chrome.storage.local`. Old keys `folder`/`concurrency`/`saveAs` are migrated once.
  - Downloads: subfolder, ask where to save, notify on finish (on), downloads at once (3), parallel chunks per stream (4).
  - Preferred quality.
  - List: sort, hide tiny clips and ads.
  - History: keep history (on), show finished downloads in the list (on).
  - Reset settings, version.
- **History:**
  - **Storage:** the last 200 entries in `chrome.storage.local`. Each entry has `{id, name, thumbnail, site, sizeBytes, finishedAt, ok, error, downloadId, request}`, where `request` holds what's needed to retry.
  - **Row actions:** Show (calls `chrome.downloads.show`), or Retry on failed rows. A Clear button empties the list.
  - **If "Keep history" is off:** nothing is written, and the 🕘 button opens an empty state saying history is off.
- **Footer 📁:** `chrome.downloads.showDefaultFolder()`. 🗑: clears this tab's list (`clearList`).

### Files (expected shape)

- `background/sources.js` — new, pure: captures → sources, filtering, titles, quality pick, sorting.
- `background/downloads.js` — new: queue, jobs, progress, notifications, history.
- `background/service_worker.js` — slimmer: capture intake + routing; `ui` port.
- `popup/` — `popup.html`, `popup.css`, and modules `main.js`, `card.js`, `listbox.js`, `menu.js`, `settings.js`, `history.js`, `nodetect.js`, plus the existing `filename.js`. `popup.js` and the HLS panel are removed.
- `content/content.js`, `content/youtube-main.js`, `content/youtube.js`, `content/vimeo.js` — send thumbnail/duration/meta; answer `vdl.rescan`.
- `manifest.json` — `notifications` permission, version 0.2.0.

### Testing

- **Unit (node --test):**
  - `sources.js`: grouping table rows, junk filter, title cleanup, preferred-quality pick incl. the no-sound fallback, and smart sort.
  - Settings migration.
  - History cap of 200.
- **End to end:** the Playwright + Chromium harness from the HLS debugging session moves into `test/e2e/` as a dev-only script. It is currently outside the repo, in the session scratchpad: `driver/run.cjs`, `driver/ui.cjs`, and the ffmpeg-generated fixture `hls/` (master playlist + separate audio rendition, served on 127.0.0.1:8765). Move these in, and generate the fixture with `ffmpeg` at test time instead of committing the `.ts` files.
  - **Setup:** `playwright-core` is a devDependency. The script uses the locally installed Chromium and does nothing if it's missing.
  - **Cases:**
    - a local HLS fixture with separate audio → the card appears with the correct default → download → valid MP4 with an audio track;
    - closing and reopening the popup mid-download keeps the progress;
    - clearing the list mid-download moves the job to the Downloads strip and it still completes;
    - a source whose formats are all ciphered renders as a locked card;
    - Force detection;
    - the junk filter hides a 5-second clip.

## Left to the builder

- Exact CSS, spacing and icons, within the approved mockups and the current navy palette.
- The hash function for source ids, the debounce timings, and the progress polling interval (≈1 s suggested).
- How `content.js` finds the page's "main" video (largest visible `<video>` is fine).
- Error wording.
- Module boundaries inside `popup/`, if a different split reads better.

## Calls made for Jibril to check

- Junk thresholds: < 20 s or < 500 KB.
- Generic sites with no thumbnail show a placeholder with the site icon.
- Hidden sources can be revealed via a "N hidden" link.
- "Audio only" is disabled for plain direct files.
- The 20 Mbps confirm moves inline onto the card.
- History holds the last 200, stored in the browser only.
- Direct-file downloads also go through the queue and count toward "Downloads at once".
