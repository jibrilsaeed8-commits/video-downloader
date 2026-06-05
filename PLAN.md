# Video Download Extension — Implementation Plan

Chromium MV3 extension that detects and downloads videos from any site, with HLS muxing and site-specific extractors for YouTube and Vimeo.

## Scope & Honest Limits

**Will work:**
- Direct progressive video files (`.mp4`, `.webm`, `.mov`) on any site
- HLS streams (`.m3u8`) — quality picker, segment download, mux to MP4 via `ffmpeg.wasm`
- DASH detection (`.mpd`) — listed for download, mux best-effort
- Vimeo public videos — parses player config
- YouTube videos whose itag streams are **not** ciphered (still a large fraction; many short/embed videos)

**Will NOT work without ongoing maintenance:**
- YouTube videos behind ciphered signatures / `n`-param transform. Implementing this means re-implementing yt-dlp's JS-decipher pipeline (downloading `base.js`, parsing it, running it in a sandboxed VM). Out of scope; we'll *detect* it and tell the user "use yt-dlp."
- Anything DRM-protected (Widevine/PlayReady). Cannot be downloaded by any extension.

**Distribution:** unpacked-load only. Will not pass Chrome Web Store review (YouTube ToS).

## Architecture

```
manifest.json (MV3)
├── background/service_worker.js   — webRequest sniffer, per-tab capture store
├── content/                       — injected on all_urls
│   ├── content.js                 — DOM <video> scan, generic page hooks
│   ├── youtube.js                 — extracts ytInitialPlayerResponse
│   └── vimeo.js                   — extracts window.playerConfig
├── popup/                         — UI shown when icon clicked
│   ├── popup.html / popup.css / popup.js
│   └── components: media list, quality picker, progress bar, settings
├── offscreen/                     — offscreen document for ffmpeg.wasm
│   ├── offscreen.html
│   └── ffmpeg-worker.js           — HLS segment fetch + mux
└── vendor/ffmpeg/                 — ffmpeg.wasm core (lazy-loaded)
```

**Why offscreen document:** MV3 service workers can't run wasm long-running tasks reliably; offscreen API is the supported escape hatch.

## Tasks

Each task is independently executable. Order matters only where listed in **deps**.

### Task 1 — Project skeleton + MV3 manifest
**Files:** `manifest.json`, `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`, `.gitignore`, `README.md` (stub).
**Spec:**
- `manifest_version: 3`, name "Video Downloader", version "0.1.0"
- Permissions: `webRequest`, `downloads`, `storage`, `scripting`, `offscreen`, `activeTab`
- `host_permissions: ["<all_urls>"]`
- `background.service_worker` → `background/service_worker.js`
- `content_scripts` with `matches: ["<all_urls>"]` → `content/content.js`, `run_at: document_idle`, `all_frames: true`
- Site-specific content scripts: youtube.js for `*://*.youtube.com/*`, vimeo.js for `*://*.vimeo.com/*` and `*://player.vimeo.com/*`
- `action.default_popup` → `popup/popup.html`, `default_title: "Video Downloader"`
- Icons declared in `action.default_icon` and top-level `icons`
- `.gitignore`: `node_modules/`, `*.log`, `.DS_Store`
- Icons: generate three simple PNGs (download-arrow glyph on solid bg) — use a tiny inline Node script or commit prebuilt; SVG → PNG is fine.

**Commit:** `feat: bootstrap MV3 manifest and project skeleton`

---

### Task 2 — Background service worker: network sniffer + capture store
**Files:** `background/service_worker.js`
**Deps:** Task 1
**Spec:**
- On `chrome.webRequest.onResponseStarted` for `urls: ["<all_urls>"]`, `types: ["media", "xmlhttprequest", "other"]`:
  - Inspect `responseHeaders` for `content-type`.
  - Classify:
    - `video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska` → `progressive`
    - `application/vnd.apple.mpegurl`, `application/x-mpegurl`, or URL ends `.m3u8` → `hls`
    - `application/dash+xml` or URL ends `.mpd` → `dash`
    - URL ends `.mp4|.webm|.mov|.mkv` even without correct content-type → `progressive`
  - Skip if URL is a `data:` or `blob:` scheme.
- Maintain `Map<tabId, MediaEntry[]>` where `MediaEntry = { id, url, kind, contentType, contentLength, foundAt, pageUrl, pageTitle }`. Generate `id` via `crypto.randomUUID()`.
- Dedupe by URL within a tab.
- Cap per-tab entries at 200 (FIFO eviction).
- On `chrome.tabs.onRemoved` / `chrome.webNavigation.onCommitted` (top frame), clear that tab's entries.
- Persist to `chrome.storage.session` (so popup can read without messaging round-trip on every open).
- Message handlers:
  - `{type: "getCaptures", tabId}` → returns array
  - `{type: "clearCaptures", tabId}` → empties
  - `{type: "addCapture", entry, tabId}` → from content scripts (DOM-discovered)
- Update `chrome.action.setBadgeText` with count per tab; badge background `#2563eb`.

**Self-test:** Load unpacked, open a site with an `<video src=".mp4">`, confirm badge increments and popup (placeholder for now) prints captures via `console.log` in service worker.

**Commit:** `feat(background): webRequest sniffer with per-tab capture store`

---

### Task 3 — Content script: DOM video discovery
**Files:** `content/content.js`
**Deps:** Task 2
**Spec:**
- On `document_idle`, scan `document.querySelectorAll("video, source")` and report each `currentSrc`/`src` (skip empty, `blob:`, `data:`).
- Set up `MutationObserver` on `document.documentElement` (subtree, attributes for `src`) to catch SPA injections. Throttle reports to once per 500ms per URL.
- Hook `HTMLMediaElement` `src` setter via injected world script (use `chrome.scripting`-style inline at top of content script): observe `Object.defineProperty` on `HTMLMediaElement.prototype.src` to catch JS-assigned URLs. Inject into `MAIN` world — content script lives in isolated world, can't see page JS directly.
- Implementation: content script appends a `<script>` element whose text body installs the hook and uses `window.postMessage({source: "vdl-hook", url})`; content script listens on `window.message`, filters `source === "vdl-hook"`, forwards via `chrome.runtime.sendMessage({type: "addCapture", entry})`.
- Send `pageTitle` from `document.title`, `pageUrl` from `location.href`.

**Commit:** `feat(content): DOM and JS-assigned video URL discovery`

---

### Task 4 — Popup UI: list + direct download
**Files:** `popup/popup.html`, `popup/popup.css`, `popup/popup.js`
**Deps:** Task 2
**Spec:**
- On open: query active tab, fetch captures via runtime message.
- Layout: header (title + clear button), list of captures grouped by `kind`, footer with "no captures? try playing the video" hint.
- Each row: type badge (MP4/HLS/DASH/etc), filename (derived from URL last segment, fallback to `pageTitle`), size (humanized from `contentLength`), action button.
- For `progressive`: button "Download" → `chrome.downloads.download({url, filename, saveAs: true})`.
- For `hls`/`dash`: button "Open downloader" → opens detailed view (Task 5 will wire this; for Task 4 stub disabled with "HLS handled in Task 5").
- Filename sanitization: replace `/[<>:"/\\|?*\x00-\x1f]/g` with `_`, trim length to 100, ensure extension.
- Empty state with onboarding text.
- Style: clean dark theme, system font, 360px wide, max 500px tall, scrollable list.

**Commit:** `feat(popup): list captures and download direct files`

---

### Task 5 — HLS download + mux via ffmpeg.wasm
**Files:** `offscreen/offscreen.html`, `offscreen/ffmpeg-worker.js`, `vendor/ffmpeg/README.md` (with version + download instructions), `background/service_worker.js` (extend), `popup/popup.js` (extend), `popup/popup.html` (extend with quality picker + progress UI)
**Deps:** Task 4
**Spec:**
- Vendor: ffmpeg.wasm `@ffmpeg/ffmpeg@0.12.x` core+ffmpeg-core js+wasm. Document download command in `vendor/ffmpeg/README.md` — do **not** commit the binaries; add to `.gitignore`. README must include exact files needed (`ffmpeg-core.js`, `ffmpeg-core.wasm`, `ffmpeg-core.worker.js`) and the CDN URL + sha256s.
- Service worker exposes:
  - `{type: "startHlsDownload", entry, qualityUrl, filename}` — creates offscreen document if missing (`chrome.offscreen.createDocument` with `reasons: ["BLOBS", "WORKERS"]`), forwards request.
  - Forwards progress events from offscreen back to popup via long-lived port.
- Offscreen page:
  - Fetches m3u8, parses it (small handwritten parser — variant playlist → list of media playlists with bandwidth + resolution; media playlist → list of `.ts` segment URLs, resolves relative URLs).
  - For variant playlist: returns variants to popup, popup shows quality picker, sends `qualityUrl`.
  - Downloads segments sequentially (configurable concurrency, default 4). Reports `{done, total, bytes}` every segment.
  - Concatenates segment bytes, writes to ffmpeg virtual FS, runs `ffmpeg -i input.ts -c copy out.mp4`, reads result, creates blob, posts blob URL back via service worker → `chrome.downloads.download({url: blobUrl, filename})`.
- Popup: HLS row "Open downloader" opens an in-popup panel with quality list (resolution + bitrate), Download button, progress bar, cancel button.
- Cancel: aborts fetch loop, tears down ffmpeg instance.
- Memory ceiling: if estimated total > 2GB (sum of segment ranges from manifest), warn user before starting.

**Self-test:** Use a known public HLS test stream (e.g., Apple's `bipbop` sample) to verify end-to-end.

**Commit:** `feat(hls): segment download and ffmpeg.wasm mux pipeline`

---

### Task 6 — Vimeo + YouTube extractors
**Files:** `content/vimeo.js`, `content/youtube.js`, `background/service_worker.js` (extend handler for site-supplied captures)
**Deps:** Task 3
**Spec:**

**vimeo.js** (runs on `*.vimeo.com` and `player.vimeo.com`):
- Wait for `window.playerConfig` or `<script>` containing `playerConfig = {...}`.
- Two strategies in priority order:
  1. Parse `window.playerConfig` if present.
  2. Fetch `https://player.vimeo.com/video/{id}/config` (id from URL or DOM) — only if same-origin permitted; otherwise skip.
- Extract `request.files.progressive[]` → array of `{url, height, fps, mime}`. Emit one capture per quality with `kind: "progressive"`, label includes resolution.
- Extract `request.files.hls.cdns.akfire_interconnect_quic.url` (or any available CDN) → one HLS capture.
- Tag each entry with `source: "vimeo"` and `extractor: true` (popup shows a small ribbon).

**youtube.js** (runs on `*.youtube.com`):
- Find `ytInitialPlayerResponse` from inline scripts: regex `var ytInitialPlayerResponse\s*=\s*(\{.+?\});` and walk script tags. Also support `window.ytInitialPlayerResponse` if assigned.
- From `streamingData.formats[]` (progressive muxed) and `streamingData.adaptiveFormats[]` (split a/v):
  - If `url` field present → uncipered; emit capture with quality label (`itag`, `qualityLabel`, `mimeType`, `bitrate`).
  - If `signatureCipher` or `cipher` field present → emit a **warning entry** `kind: "ciphered"` with text "YouTube ciphered stream — use yt-dlp; in-browser decipher not supported." Popup renders these as disabled rows with the explanation.
- On `yt-navigate-finish` event (YouTube SPA), re-scan.
- Tag with `source: "youtube"`, `extractor: true`.

**Commit:** `feat(extractors): Vimeo and YouTube progressive stream extraction`

---

### Task 7 — Polish, settings, README
**Files:** `popup/popup.html` (settings panel), `popup/popup.js` (extend), `README.md` (full), `LICENSE`
**Deps:** Tasks 1–6
**Spec:**
- Settings panel (gear icon in popup header):
  - Default save folder (relative under user's Downloads — `chrome.downloads.download` `filename` supports subpaths)
  - HLS segment concurrency (1–8, default 4)
  - "Ask where to save each time" toggle (saveAs)
  - Persisted in `chrome.storage.local`
- Badge color flips amber when only ciphered streams found (signals "detected but cannot download").
- README:
  - Install (load unpacked, dev mode on)
  - Vendor step (download ffmpeg.wasm files into `vendor/ffmpeg/`)
  - Feature matrix, scope limits, troubleshooting
  - Privacy: no network calls outside the user's downloads; ffmpeg runs locally
- LICENSE: MIT, attribution to ffmpeg.wasm.

**Commit:** `feat: settings, badge polish, full README`

## Conventions

- Vanilla JS, no build step. (Avoids subagent toolchain pain; ffmpeg.wasm is loaded via ES modules from `vendor/`.)
- ES2022; service worker is a module (`"type": "module"` in manifest entry).
- No external runtime deps beyond ffmpeg.wasm.
- Each task commits independently. No global lint, but code must be self-consistent within a file (2-space indent, single quotes, semicolons).
- No `console.log` in production paths beyond the service worker debug channel.

## Out-of-scope (explicitly)

- Build tooling (esbuild/vite). Not needed.
- TypeScript. Plain JS keeps subagent tasks scoped.
- Tests. Manual smoke per task; could add later.
- Firefox port. MV3 differs; Chromium only.
