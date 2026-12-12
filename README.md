# Video Downloader

A Chromium MV3 browser extension that detects and downloads videos from web pages, including direct progressive files, HLS streams (muxed to MP4 via ffmpeg.wasm), and site-specific extractions for Vimeo and YouTube.

**Status: 0.1.0 — unpacked-load only.** This extension is not published to the Chrome Web Store and must be side-loaded in developer mode. It will not pass Web Store review due to YouTube ToS restrictions.

---

## Feature Matrix

| Format | Detection | Download | Notes |
|---|---|---|---|
| MP4 / WebM / MOV direct | Yes | Yes | Via network sniffer + DOM scan |
| HLS (`.m3u8`) | Yes | Yes — muxed to MP4 | Requires ffmpeg.wasm vendor files |
| DASH (`.mpd`) | Detected | Disabled | Listed in UI; mux not yet implemented |
| Vimeo public videos | Yes (extractor) | Yes | Progressive streams only |
| YouTube — uncipered streams | Yes (extractor) | Yes | Many short/embed videos |
| YouTube — ciphered streams | Detected | Disabled | Shown as amber badge; use yt-dlp |
| DRM (Widevine/PlayReady) | No | No | Cannot be downloaded by any extension |

---

## Install

### Prerequisites

- Google Chrome (or any Chromium-based browser) with **Developer mode** enabled at `chrome://extensions`
- Node.js is **not required** at runtime — there is no build step

### 1. Clone the repository

```bash
git clone https://github.com/YOUR_USERNAME/video-download-extension.git
cd video-download-extension
```

### 2. Download ffmpeg.wasm vendor files

HLS muxing requires four files from `@ffmpeg/ffmpeg@0.12.10` and `@ffmpeg/core@0.12.6`. They are not committed to the repository (binary/LGPL). Place them at:

```
vendor/ffmpeg/ffmpeg.js
vendor/ffmpeg/814.ffmpeg.js
vendor/ffmpeg/ffmpeg-core.js
vendor/ffmpeg/ffmpeg-core.wasm
```

See `vendor/ffmpeg/README.md` for the exact CDN URLs and a download snippet.

### 3. Load the extension unpacked

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** and select the `video-download-extension` folder.
4. The Video Downloader icon appears in the toolbar.

---

## Usage

1. **Browse** to a page that contains a video.
2. **Play** the video so it begins loading (the network sniffer captures the stream URL).
3. **Click the Video Downloader icon** in the toolbar.
4. The popup shows a list of detected streams. The badge on the icon shows the count.
5. **Pick a stream** and click **Download** (for direct files) or **Open** (for HLS streams).
6. For HLS: choose a quality variant, adjust the parallel-chunks slider if needed, and click **Start Download**. Progress is shown in real time. The final MP4 is saved to your Downloads folder.

---

## Settings

Click the **gear icon** (⚙) in the popup header to open the Settings panel.

| Setting | Default | Description |
|---|---|---|
| Download subfolder | *(empty)* | Relative path appended to your Downloads folder (e.g. `Videos` saves to `Downloads/Videos/`). Leave blank to save directly to Downloads. |
| Parallel HLS chunks | 4 | Number of HLS segments fetched concurrently. Range: 1–8. Higher values are faster on fast connections but use more memory. |
| Ask where to save each time | On | When enabled, Chrome shows a Save As dialog for each download. Turn off to save silently to the configured folder. |

Settings are persisted via `chrome.storage.local` and survive browser restarts.

---

## Architecture

The extension consists of four cooperating components. The **service worker** (`background/service_worker.js`) listens on `webRequest.onResponseStarted` for all tabs, classifies URLs by content-type and path extension, maintains a per-tab capture store in memory and `chrome.storage.session`, and routes download commands. The **content scripts** (`content/content.js`, `content/youtube.js`, `content/vimeo.js`) scan the DOM for `<video>` elements, intercept JS-assigned `src` attributes via a `MAIN`-world hook, and parse site-specific player APIs (Vimeo `playerConfig`, YouTube `ytInitialPlayerResponse`). The **popup** (`popup/popup.js`) renders the capture list, handles direct downloads via `chrome.downloads`, drives the HLS quality-picker panel, and manages settings. For HLS, the popup delegates muxing to an **offscreen document** (`offscreen/ffmpeg-worker.js`) which fetches segments concurrently, writes them to ffmpeg.wasm's virtual filesystem, runs `ffmpeg -i input.ts -c copy out.mp4`, and returns a blob URL that the service worker passes to `chrome.downloads.download`.

---

## Limitations & Scope

**Will NOT work without ongoing maintenance:**

- **YouTube ciphered streams** — Implementing this requires re-implementing yt-dlp's JS decipher pipeline (downloading `base.js`, parsing the signature function, running it in a sandboxed VM). Out of scope. The extension *detects* ciphered streams and shows an amber badge with a note to use yt-dlp.
- **DRM-protected content** (Widevine, PlayReady, FairPlay) — Cannot be downloaded by any browser extension. The decryption keys never leave the trusted execution environment.
- **Authenticated / cookie-gated HLS** — Segment requests that require session cookies may fail if the offscreen document's fetch context does not share the page's cookie jar.
- **Live HLS streams** — The extension downloads the VOD manifest as a snapshot. Live/event streams with sliding windows are not supported; only the segments available at probe time are downloaded.

---

## Privacy

- The extension makes **no network requests of its own**. All fetches are initiated by the user (clicking Download) and go directly to the same server that served the original video.
- ffmpeg.wasm runs **entirely locally** in the offscreen document — no data is sent to any external service.
- No analytics, telemetry, or third-party scripts are included.
- `chrome.storage.local` (settings) and `chrome.storage.session` (capture cache) are used. No data leaves the browser.

---

## Troubleshooting

**Badge shows a number but the popup list is empty**
: Reload the popup. The service worker may have woken from idle and the in-memory capture store was re-populated from session storage just after the popup queried it. Click the ↺ refresh button.

**HLS download starts but progress stalls at 0%**
: The offscreen document could not load ffmpeg.wasm. Verify the three `vendor/ffmpeg/` files are present and match the expected filenames. Open `chrome://extensions`, click the extension's service worker link, and check the console for errors.

**"Probe failed" error when opening an HLS stream**
: The stream URL may require authentication cookies or have expired. Try refreshing the page, playing the video again, then clicking Download.

**Downloaded MP4 file is corrupt or won't play**
: This can happen if some HLS segments failed to download (network error). Re-download with a lower concurrency setting (try 1–2). Also check that ffmpeg-core.wasm is the correct file for your ffmpeg-core.js version.

**Amber badge but no downloadable streams**
: All detected streams are YouTube ciphered. Use [yt-dlp](https://github.com/yt-dlp/yt-dlp) (`yt-dlp <URL>`) to download these.

---

## Development

No build step is required. Edit any `.js` file and reload the extension at `chrome://extensions` (click the ↺ reload icon next to the extension).

**Manual smoke test checklist:**

- [ ] Open a page with a direct `.mp4` link; verify badge increments and Download works.
- [ ] Open a public HLS test stream (e.g. Apple's `bipbop_4x3` sample); verify quality picker, progress bar, and final MP4.
- [ ] Open a Vimeo public video; verify extractor badge and download.
- [ ] Open a YouTube video; verify uncipered streams appear and ciphered streams show amber badge.
- [ ] Verify settings save and reload correctly across popup open/close.

---

## Credits

- [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) — WebAssembly port of FFmpeg, used for HLS muxing. Bundled LGPL/GPL components; see NOTICE in LICENSE file.
- Inspired by [yt-dlp](https://github.com/yt-dlp/yt-dlp) for the site-extraction approach and honest scope limits.

---

## License

MIT — see [LICENSE](./LICENSE).
