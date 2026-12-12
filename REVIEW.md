# Code Review — Video Downloader extension

Reviewed: 2026-12-12 · Scope: all source files (background, content, offscreen, popup, manifest) at `d0eb774` plus the uncommitted ffmpeg-loader change.
Repo reviewed: `~/video-download-extension` (the one with full history). `~/Downloads/video-downloader-extension-full` is an identical one-commit copy that is pushed to GitHub.

Overall: the structure is clean (shared in-flight promises, port buffering, FS cleanup, honest scope limits). The problems are mostly about **what happens on real sites**: the HLS pipeline can't run as vendored, several capture paths mislabel or miss streams, and big downloads will run out of memory.

---

## Critical — breaks a core feature

### C1. ffmpeg.wasm worker chunk is missing, so every HLS download fails at the mux step
`vendor/ffmpeg/ffmpeg.js` (the 0.12 UMD build) starts its worker with `new Worker(new URL(e.p + e.u(814), …))`, which loads **`814.ffmpeg.js`** from the same folder. That file isn't in `vendor/ffmpeg/` and isn't in the README's file list. The uncommitted change in `offscreen/ffmpeg-loader.js` deals with `ffmpeg-core.worker.js`, which is a different file and isn't the cause.
**Fix:** copy `814.ffmpeg.js` from `@ffmpeg/ffmpeg@0.12.10/dist/umd/` next to `ffmpeg.js`, add it to `vendor/ffmpeg/README.md`, and test one real HLS download from start to finish. If the worker still fails, pass `classWorkerURL: chrome.runtime.getURL('vendor/ffmpeg/814.ffmpeg.js')` to `load()`.

### C2. HLS with separate audio is saved without sound
`offscreen/m3u8-parser.js` ignores `#EXT-X-MEDIA:TYPE=AUDIO`. Most modern HLS (Vimeo included) keeps audio in its own rendition, so the selected variant is video-only and the MP4 is silent.
**Fix:** parse `EXT-X-MEDIA` groups, attach the `AUDIO` group's URI to each variant, download both playlists, and mux with `-i video.ts -i audio.ts -map 0:v -map 1:a -c copy`.

### C3. The whole video is held in memory about 4 times, so large downloads crash
`hls-downloader.js` keeps every segment, `_concat` copies them into one buffer, `writeFile` copies that into the wasm FS, and the output is a 4th copy. On top of that, wasm32 has a hard 2–4 GB limit. A 1–2 GB video will kill the offscreen document.
**Fix (in steps):** (a) free `results[i]` after the concat and write segments to the ffmpeg FS one by one using the concat demuxer instead of one big buffer; (b) warn the user above about 1.5 GB (estimate it from bandwidth × duration, since the probe already returns `totalDuration`).

---

## High — wrong results on real sites

### H1. DOM-found `.m3u8` sources are stored as "progressive"
`content/content.js:32` hard-codes `kind: 'progressive'` for every `<video src>`. Dedup in `addCapture` is by URL, so if the DOM scan finds a playlist first, the network sniffer's correct `hls` entry gets dropped. Clicking Download then saves the playlist text file.
**Fix:** move `classifyMedia` into the `addCapture` handler in the SW and reclassify any DOM entry whose `kind` is `progressive`.

### H2. YouTube extractor re-reads the first video after SPA navigation
`content/youtube.js:166` reruns on `yt-navigate-finish`, but `ytInitialPlayerResponse` in the inline `<script>` comes from the **first** page load. Later videos get the first video's formats under the new title. (`webNavigation.onCommitted` doesn't fire for SPA navigations, so the old captures also stay.)
**Fix:** read the fresh response in the MAIN world (`document.querySelector('ytd-app')?.data?.playerResponse` or the player's `getPlayerResponse()`) through the bridge, and clear the tab's captures on `webNavigation.onHistoryStateUpdated`.
Also, adaptive formats are video-only or audio-only. Label them that way ("1080p · video only") so users don't download silent files.

### H3. Vimeo embeds on other sites are never extracted
`manifest.json` runs `vimeo.js` without `all_frames: true`. On third-party sites `player.vimeo.com` is always an iframe, so Strategy 3 (`tryFetchConfig`) never runs where it's needed.
**Fix:** add `"all_frames": true` to the Vimeo content script entry.

### H4. MAIN-world hooks are injected as inline `<script>`, which CSP blocks on many big sites
`content.js:123` and `vimeo.js:159` use `script.textContent = …`. Any site with a strict CSP (including YouTube, Vimeo and most large platforms) blocks this without an error, so the `src`-setter hook and the Vimeo bridge do nothing.
**Fix:** put the hook in its own file and register it in the manifest with `"world": "MAIN"` (Chrome 111+). It then runs before page scripts, and CSP doesn't apply.

### H5. Range-request streams fill the list with fragment entries
The sniffer dedups by full URL. Players that fetch in chunks (`&range=…`, `&rn=…`, `bytes=` query params, googlevideo `videoplayback`) produce dozens of near-identical "videos", each a few seconds long, until the 200 cap.
**Fix:** dedup on a normalised key (strip `range`, `rn`, `rbuf`, `bytestart`/`byteend` style params), and skip `googlevideo.com/videoplayback`, since the YouTube extractor already covers it.

### H6. A single failed segment aborts the whole HLS download
`hls-downloader.js:88` throws on the first non-OK response, with no retry. On a 1,000-segment video, one CDN blip wastes everything. When one worker fails, the others also keep fetching.
**Fix:** retry each segment 3× with backoff (skip retries on 4xx other than 408/429), and abort an internal controller on fatal errors so the other workers stop.

### H7. Long downloads depend on the service worker staying alive
`service_worker.js:467` waits on one `sendMessage` response for the whole download and keeps `hlsActiveIds` and `hlsPorts` only in memory. If Chrome restarts the SW part-way (it can after about 5 minutes of a single event), the reply channel closes, the result is lost and the blob is never saved.
**Fix:** have the offscreen doc reply immediately with "started", then send `hls.done {blobUrl}` / `hls.error` as separate messages that the SW handles as new events.

---

## Medium

- **M1. Cancel does nothing during muxing.** `offscreen.js:118` removes the AbortController before `muxTsToMp4`, so a cancel during muxing still saves the file afterwards. Keep the controller until the end and check `signal.aborted` before `chrome.downloads.download`. Also use `ffmpeg.terminate()` to really stop a running mux.
- **M2. Blob URLs are never revoked.** `offscreen.js:132`. The MP4 stays in memory until the 30 s close timer, and back-to-back downloads add up. Revoke after `chrome.downloads.onChanged` reports `complete`.
- **M3. Bad filenames for HLS and network captures.** `inferFilename` prefers the last URL segment, so HLS saves as `master.mp4`, `index.mp4` or `playlist.mp4`, and YouTube as `videoplayback.mp4`. Network captures have `pageTitle: null` (`service_worker.js:351`). Fill `pageTitle` from `chrome.tabs.get(tabId)` in the sniffer, and prefer the title when the URL name is generic.
- ~~**M4. Popup loses track of in-flight HLS downloads.**~~ **Done in v0.2** (downloads live in the service worker's queue; the popup re-subscribes and shows them on reopen). Chrome closes popups on blur, and reopening has no way to find the running `requestId`. Store active downloads in `chrome.storage.session` and reconnect the port on popup open (or show progress in the badge).
- **M5. `sanitizeFilename` misses Windows rules.** Trailing dots and spaces and reserved names (`CON`, `NUL`, `COM1`…) make `chrome.downloads` fail with "Invalid filename". The settings `folder` value isn't sanitised at all (`popup.js:42`).
- **M6. `restoreFromSession` can overwrite fresh captures.** `service_worker.js:545` calls `captureMap.set` with stored data even if the tab already got new entries during the async read. Merge instead of replacing.
- **M7. Fetches use `credentials: 'omit'` and no Referer.** Many CDNs return 403 for playlists and segments without cookies or a Referer. Consider `credentials: 'include'` for same-site playlists, or a `declarativeNetRequest` rule that adds the page's Referer to the extension's own requests.

## Low / cleanup

- `youtube.js` and `vimeo.js` duplicate `extractBalancedJson`, `parseJsonLoose` and the unused `extractFromScripts`. Move them into a shared `content/util.js`.
- In `service_worker.js`, the `clearCaptures` / `addCapture` error branches `return true` after already responding (lines 405, 422). It's harmless but inconsistent; use `return false`.
- The section numbering in `service_worker.js` is out of order (10 before 2, and an empty section 5).
- `vimeo.js` `titleObserver` watches the whole document subtree. Observe `<title>` only.
- Popup `sendMessage` for `hls.probe` / `hls.cancel` reaches the offscreen doc directly as well as the SW (the offscreen doc also listens), so the playlist is fetched twice. Prefix SW-to-offscreen messages (e.g. `offscreen.hls.probe`) so only one side handles each.
- There are no tests. `parseM3U8`, `classifyMedia`, `sanitizeFilename` and `inferFilename` are pure functions and easy to cover with `node --test`.

---

## Suggested order
1. **C1** (one file, which unblocks all HLS testing) → test a real HLS download.
2. **H1, H3, H4, H5**: small manifest and classification changes with a big effect on what gets detected.
3. **C2 + H6 + M1**: HLS correctness (audio, retries, cancel).
4. **C3 + H7 + M2**: large-file robustness.
5. **M3–M5**: filenames and popup UX, then the Low items and tests.
