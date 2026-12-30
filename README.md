# Video Downloader

A Chrome, Edge and Firefox MV3 browser extension that detects and downloads videos from web pages, including direct progressive files, HLS streams (muxed to MP4 via ffmpeg.wasm), and site-specific extractions for Vimeo and YouTube.

**Status: 1.0.3 — unpacked-load only.** This extension is not published to a store and must be side-loaded in developer mode. It will not pass Web Store review due to YouTube ToS restrictions. `npm run build` makes the per-browser packages (see Development).

---

## Feature Matrix

| Format | Detection | Download | Notes |
|---|---|---|---|
| MP4 / WebM / MOV direct | Yes | Yes | Via network sniffer + DOM scan |
| HLS (`.m3u8`) | Yes | Yes — muxed to MP4, MP3 (320/192/128 kbps), or original audio (.m4a); other named audio tracks (e.g. YouTube's dubbed languages) as MP3 192 kbps | Separate audio renditions are merged in. Requires ffmpeg.wasm vendor files |
| HLS / DASH live | Yes | Recorded — **● Record** / **Stop**, saved as MP4 parts (M4A for audio-only streams such as radio; **Record as MP3** in the ▾ menu) | From the live edge, or from the oldest piece still listed (Settings); a new part every 30 min or 1 GB. Live DASH needs a numbered template with the manifest clock, or a SegmentTimeline |
| HLS encrypted (AES-128) | Detected | Disabled | Shown as a locked card |
| DASH (`.mpd`) | Yes | Yes — muxed to MP4 (WEBM / MKV when the codecs need it), MP3 (320/192/128 kbps), or original audio (.m4a / .webm / .mka) | SegmentTemplate (incl. SegmentTimeline), SegmentList and SegmentBase. The longest period is used (the newest one for a live manifest). Pieces named like files (e.g. `seg_12.m4v`) don't get their own cards. Protected (DRM) manifests are locked cards. Requires ffmpeg.wasm vendor files |
| Vimeo public videos | Yes (extractor) | Yes | Progressive files and HLS streams |
| YouTube — uncipered streams | Yes (extractor) | Yes | Many short/embed videos |
| YouTube — ciphered or player-only (SABR) streams, which is most videos | Detected | Disabled | Locked card (amber badge when everything is locked); use yt-dlp |
| YouTube 720p+ with sound | — | Not yet | Or one click with the optional yt-dlp helper (below) |
| Subtitles (HLS, DASH) | Yes | Yes: **Save subtitles** on the card, as a .vtt or .ttml file | HLS and DASH: WebVTT or TTML, in one file or in pieces, also packed in MP4. YouTube captions come through the yt-dlp helper (below). Not yet: live streams |
| DRM (Widevine/PlayReady) | No | No | Cannot be downloaded by any extension |

---

## YouTube 720p and higher (optional helper)

The browser cannot fetch most YouTube streams itself. A small helper lets the
extension run [yt-dlp](https://github.com/yt-dlp/yt-dlp) for you: a YouTube card
then has **Download with yt-dlp**. The file goes to your Downloads folder, at
the quality set in Settings (or the next one down).

You need Node.js, yt-dlp and ffmpeg. Click the button once and the card shows
the setup command with your extension's ID. Run it in this folder:

- Windows: `powershell -ExecutionPolicy Bypass -File helper\install.ps1 -ExtensionId <ID>`
  (remove with `-Uninstall`)
- Linux: `sh helper/install.sh <ID>` (remove with `--uninstall`). Snap and
  Flatpak browsers can't use it.

If YouTube asks for a sign-in ("confirm you're not a bot"), the card offers
**Use my sign-in**. That hands this browser's youtube.com cookies to yt-dlp for
that one download, through a temporary file that is deleted afterwards. They are
your login: YouTube may restrict accounts used with yt-dlp.

## Install

### Supported browsers

| Browser | Status |
|---|---|
| Google Chrome 111+ | Supported; tested (unit and end-to-end suites) |
| Microsoft Edge | Supported; the end-to-end suite passes on Edge 159 with the built `dist/edge` folder |
| Firefox 128+ | Supported from the `dist/firefox` build; the end-to-end suite passes on Firefox 162 |
| Opera, Opera GX | Not tested, and no plan to test it |

Works on Windows and Linux. On 2026-12-24 both suites passed on Ubuntu 24.04: all unit tests, and all 27 end-to-end cases in each of Chromium 160, Firefox 162, Firefox ESR 153 and the Snap builds of Chromium 159 and Firefox 162. In the Flatpak builds of Chromium and Firefox, a download from the popup, its notification and the click that shows the file were tested (see [Linux](#linux)).

### Prerequisites

- Chrome or Edge with **Developer mode** enabled at `chrome://extensions` (the source folder loads as it is), or Firefox 128+ with the `dist/firefox` build
- Node.js 22.2 or newer, but **not** to load the source folder in Chrome or Edge; it is only needed for `npm run build` (Firefox and store packages), the unit tests and the end-to-end tests. On Linux, check `node --version`: the `nodejs` package of Ubuntu 24.04 (Node 18) is too old for all of them, and that of Debian 13 (Node 20.19) has what the build needs but is too old for the tests. If yours is too old, get Node from [nodejs.org](https://nodejs.org/en/download)

### 1. Get the source

```sh
git clone https://github.com/jibrilsaeed8-commits/video-downloader.git
cd video-downloader
```

The folder you load is the one that holds `manifest.json`.

### 2. Download ffmpeg.wasm vendor files

HLS muxing requires four files from `@ffmpeg/ffmpeg@0.12.10` and `@ffmpeg/core@0.12.6`. They are not committed to the repository (binary/LGPL). Place them at:

```
vendor/ffmpeg/ffmpeg.js
vendor/ffmpeg/814.ffmpeg.js
vendor/ffmpeg/ffmpeg-core.js
vendor/ffmpeg/ffmpeg-core.wasm
```

See `vendor/ffmpeg/README.md` for the exact CDN URLs and a download snippet for bash and for PowerShell.

### 3. Load the extension unpacked

In Chrome or Edge:

1. Open `chrome://extensions` (`edge://extensions` in Edge).
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** and select the `video-downloader` folder.
4. The Video Downloader icon appears in the toolbar.

In Firefox:

1. Run `npm run build -- firefox`.
2. Open `about:debugging` > **This Firefox** > **Load Temporary Add-on**.
3. Pick `manifest.json` in `dist/firefox`, or `dist/video-downloader-firefox-<version>.zip`. Both load the same add-on. Firefox removes a temporary add-on when it closes, so load it again after a restart.

### Linux

The steps are the same; what differs is which folders the browser can read. That depends on how it was installed:

- **deb package** (Google's, Microsoft's or Mozilla's): nothing to watch for. The folder can be anywhere you can read.
- **Snap** (Ubuntu's own Firefox and Chromium): keep the folder in your home folder and not in a hidden one (`~/video-download-extension` is fine, `~/.local/…` is not). A Snap can't see `/tmp`.
- **Flatpak Firefox**: pick the **zip**, not `manifest.json`. The sandbox shows Firefox only the one file you pick, so with `manifest.json` the add-on is listed, but has no icon and does nothing ([Mozilla bug 1852990](https://bugzilla.mozilla.org/show_bug.cgi?id=1852990)). The other way is to keep the folder in `~/Downloads`, which the Flatpak can read.
- **Flatpak Chrome or Edge**: keep the folder in `~/Downloads` or `~/Documents`, which their sandboxes can read.

What was tested: both Flatpak browsers in their real sandbox with the folder in `~/Downloads`, both Snaps with everything in the home folder, and, in Mozilla's deb, that the zip works when it is the only file Firefox can see while `manifest.json` on its own gives the dead add-on. The Snaps ran on a system that doesn't enforce Snap's folder limits (WSL), so the hidden-folder rule comes from the packages' published permissions.

When a download finishes, the desktop shows a notification; clicking it opens the file manager at the file. In a Flatpak this goes through the desktop's portal, which GNOME and KDE provide.

---

## Usage

1. **Browse** to a page with a video and **play** it (many sites only load the stream once it plays).
2. **Click the Video Downloader icon.** The badge shows how many videos were found.
3. Each video is a **card**: thumbnail, title, a quality dropdown and a **⤓ Get** button. Cards with no preview from the site (or a preview that won't load) get a frame of the video itself, grabbed while the popup is open. That works for MOV/MP4 files whose index sits at the end (most camera and phone files) and for codecs the browser can't play, such as ProRes (ffmpeg draws those). A file card shows its quality (720p…) once the page's player or the preview frame has read the video's size. A stream that is a single playlist with no list of qualities (short-clip sites serve these) shows its quality and exact size too when its pieces are fMP4: they are read from the stream's small header piece, which also tells whether it has sound. A stream with no sound gets no MP3 rows.
   - The dropdown is grouped into **Video + audio**, **Video only — no sound** and **Audio only**, with sizes (≈ = estimate). It starts on your preferred quality with sound. One row per quality (a stream's duplicate copies of the same quality are folded into the H.264 one); 50/60 fps rows say so. When the page's own scripts name the playlists of other qualities (a player config, say), those qualities are listed too, even before the player loads them; a playlist that is only named in a script never gets a card of its own.
   - **Audio only** starts with **MP3 · 320 / 192 / 128 kbps** for every video with sound — streams and plain files alike — converted in the browser by ffmpeg.wasm. The site's own audio (M4A) follows, when it has one.
   - The **pencil** renames the file. The **cross** hides the card.
   - The **arrow** menu next to ⤓ Get: Download · Download as… (pick a folder) · Download as MP3 (at the MP3 quality in Settings, 192 kbps by default) · Copy URL · Details.
4. Progress shows on the card and keeps going if you close the popup. Downloads whose card is gone (page changed, list cleared) show in the **Downloads** strip at the top; only **Cancel** stops a download.
5. **Live streams** get a red **LIVE** badge and a **● Record** button instead of ⤓ Get. Recording starts at the live edge (with up to the last 30 s the stream still lists), or with **Settings → Record live streams from the oldest part still available** from the start of the stream's rewind (DVR) window, and runs in the background — close the popup, even the stream's tab. The card reads **● Recording 12:34 · 210 MB**; **Stop** saves it. It also saves on its own when the stream ends or stops sending video for 60 s. Every 30 minutes (or 1 GB) the recording so far is saved as `Title (part N).mp4` and its memory is freed, so there is no length limit; a recording that never reaches a part boundary is saved as `Title.mp4`. An audio-only stream (radio) is saved as `.m4a`, and **▾ → Record as MP3** saves any live stream's sound as MP3 parts. Parts never ask where to save. Other downloads keep running while you record; a normal stream download or MP3 conversion only delays a part's save until it finishes.
6. Footer: **gear** Settings · **No video?** (tips + Force detection) · **clock** History · **folder** open the downloads folder · **bin** clear the list.

Very large HLS or DASH downloads (over 20 Mbps, about 4K, or estimated over 1.5 GB) ask for confirmation on the card before starting. Tiny clips and ads (under 20 s or 500 KB) are hidden; a "N hidden — show" link brings them back.

---

## Settings

Click the **gear** in the popup footer. Every change saves immediately (`chrome.storage.local`).

| Setting | Default | Description |
|---|---|---|
| Subfolder | *(empty)* | Folder inside your Downloads folder (e.g. `Videos`). |
| Ask where to save each time | Off | Show a Save As dialog for every download. |
| Notify when a download finishes | On | Desktop notification; click it to show the file. |
| Downloads at once | 3 | 1–6. Only one HLS stream is fetched/muxed at a time; the rest wait. |
| Parallel chunks per stream | 4 | HLS segments fetched at once (1–16). |
| Preferred quality | 1080p | Highest / 1080p / 720p / 480p — picks the closest format that has sound. |
| Sort | Smart | Smart (main video first, then by size), Newest first, Oldest first. |
| Hide tiny clips and ads | On | Hides sources under 20 s or 500 KB (never site-extracted videos or the page's main video). |
| Keep a history of downloads | On | Last 200 downloads, stored in this browser only. |
| Show finished downloads in the list | On | Finished cards show "✓ Downloaded · Show". |
| MP3 quality | 192 kbps | 320 / 192 / 128 kbps, used by "Download as MP3" and when a card's default is audio only. |
| Record live streams from the oldest part still available | Off | Start a live recording at the start of the stream's rewind window instead of the live edge. |

Settings from v0.1 (subfolder, parallel chunks, Ask where to save) are migrated automatically.

---

## Architecture

The extension has four parts. The **service worker** (`background/`) captures media URLs (`webRequest` sniffer plus content-script reports), probes HLS playlists and DASH manifests (`dash-probe.js`, reading `.mpd` files with the DOM-free `offscreen/mpd-parser.js`), groups captures into one card per source (`sources.js`; one-quality-per-playlist HLS of the same length becomes one card, and playlists only named in page scripts can add qualities to such a card but never make one; page-scan reports of YouTube's `googlevideo.com` player URLs — ads, previews — and of audio files — UI sounds such as YouTube's voice-search chimes — are ignored, and so are files that are pieces of a probed DASH manifest on the same tab), sets the site's Referer for its own requests (`referer.js`), and runs the download queue (`downloads.js`): direct files via `chrome.downloads`, HLS via the offscreen document, with history and notifications. The **content scripts** (`content/`) scan the DOM for `<video>` elements, find `.m3u8` URLs named in inline scripts (`hls-hints.js`), hook JS-assigned `src` in the page's `MAIN` world, report the page's main video, and read Vimeo `playerConfig` / YouTube player responses. The **popup** (`popup/`, plain ES modules) subscribes to the service worker over a `ui` port and renders cards, the Downloads strip, Settings, History and "No video?". The **offscreen document** (`offscreen/`) fetches HLS segments and DASH pieces straight into ffmpeg.wasm's virtual filesystem, muxes them (video + separate audio, or audio only), encodes MP3s (from a stream or a fetched file, up to 1.5 GB), and hands a blob URL back to the queue to save.

### File layout

`background/` (service worker)

- `service_worker.js`: entry point; wires the modules together and registers the listeners.
- `messages.js`: routes runtime messages and the popup's `ui` port, checking the sender.
- `popup-api.js`: one handler per popup request.
- `ui-hub.js`: keeps open popups up to date.
- `tab-state.js`: per-tab captures, page details, renames, hidden cards and the probe cache.
- `capture-intake.js`: takes captures from the network sniffer and content scripts.
- `capture-classify.js`: what kind of media a URL is, and which captures are noise.
- `capture-store.js`: how captures are keyed and merged.
- `media-utils.js`: re-exports the capture helpers.
- `file-check.js`: checks that a file link is really a video.
- `hls-probe.js`: reads HLS playlists.
- `dash-probe.js`: reads DASH manifests.
- `private-address.js`: stops public pages pointing the extension at the local network.
- `sources.js`: turns a tab's captures into cards.
- `source-options.js`: the dropdown rows of a card.
- `source-merge.js`: folds cards of the same video into one.
- `source-view.js`: card titles, sort order and file names.
- `filename-core.js`: filename sanitising, shared with the popup.
- `download-controller.js`: connects the download queue to the browser.
- `downloads.js`: the queue's entry point.
- `queue.js`: the download queue.
- `queue-live.js`: live recordings and their parts.
- `queue-save.js`: saves a finished recording or stream, and tries once more under a plain name if the browser refuses the real one.
- `queue-history.js`: download history.
- `queue-offscreen-hosts.js`: hosts whose files need the offscreen fetch.
- `queue-resume.js`: resumes jobs after a service worker restart.
- `job-kinds.js`: what kind of job a download request makes.
- `offscreen-client.js`: the service worker's side of the offscreen page.
- `offscreen-host.js`: where the offscreen page runs (Chrome and Edge, or Firefox).
- `background.html`: the Firefox event page.
- `preview-frames.js`: asks for preview frames, and for the length and size of files the page couldn't show, and stores them.
- `badge.js`: the toolbar badge.
- `referer.js`: sets the site's Referer on the extension's own requests.
- `settings.js`: the settings object, shared with the popup.
- `settings-cache.js`: the service worker's copy of the settings.
- `content-scripts.js`: which scripts to inject into a tab that has none yet.

`offscreen/` (offscreen page)

- `offscreen.html`: the page itself.
- `offscreen.js`: entry point and message handler table.
- `sender-check.js`: only the service worker may give orders.
- `registry.js`: the running jobs.
- `job-stream.js`: downloads an HLS or DASH quality and muxes it.
- `job-file.js`: downloads a direct file or converts it to MP3.
- `job-live.js`: records a live stream into parts.
- `job-request.js`: reads the job messages.
- `job-output.js`: the output name and type of a stream job.
- `messages.js`: progress and finish messages to the service worker.
- `abort.js`: the shared "cancelled" error.
- `ffmpeg-loader.js`: loads ffmpeg.wasm.
- `ffmpeg-lock.js`: one user of ffmpeg.wasm at a time.
- `hls-downloader.js`: fetches playlists and segments with retry and cancel.
- `live-recorder.js`: polls a live stream and collects its pieces.
- `live-track.js`: decides which live pieces are new and when a part is full.
- `http-helpers.js`: small request helpers, shared with `background/`.
- `blob-reader.js`: reads a response into a Blob without filling memory.
- `thumbnail.js`: grabs preview frames and reads a file's length and size.
- `mov-head.js`: makes the start of a MOV/MP4 file playable on its own.
- `m3u8-parser.js`: HLS playlist parser.
- `mpd-parser.js`: entry point of the DASH reader.
- `mpd-manifest.js`: reads a manifest's period and qualities.
- `mpd-segments.js`: the pieces of a finished stream.
- `mpd-live.js`: the pieces of a live stream.
- `mpd-pieces.js`: tells a DASH piece from a whole video file.
- `xml-lite.js`: XML reader that needs no DOM.

`popup/`

- `popup.html`, `popup.css`: markup and styles.
- `main.js`: entry point; subscribes to the service worker and renders the list.
- `card.js`: one source card and its states.
- `card-controls.js`: rename, quality select and Download button.
- `card-details.js`: the details list.
- `card-progress.js`: progress bar and text.
- `card-thumb.js`: thumbnail frame.
- `icons.js`: the popup's icons as SVG drawings, and the signs beside words.
- `keep-card.js`: when to keep a card instead of rebuilding it.
- `listbox.js`: quality dropdown.
- `menu.js`: the ▾ menu.
- `popover.js`: the floating panel under the dropdown and menu.
- `strip.js`: the Downloads strip.
- `settings.js`: Settings view.
- `history.js`: History view.
- `nodetect.js`: "No video?" view.
- `format.js`: display helpers.

`content/` (content scripts)

- `content.js`: finds video in the page and reports it.
- `page-hook.js`: reports `src` values set by page JavaScript.
- `hls-hints.js`: finds playlist addresses in page scripts.
- `extractor-util.js`: helpers shared by the site extractors.
- `youtube.js`, `youtube-main.js`: YouTube extractor and its page-world bridge.
- `vimeo.js`, `vimeo-main.js`: Vimeo extractor and its page-world bridge.

`test/`

- `*.test.js`: unit tests.
- `helpers/async.js`: waiting helpers.
- `helpers/chrome-stub-sw.js`: stand-in `chrome` global for the service worker.
- `helpers/chrome-stub-sw-install.js`: installs that stub on import.
- `helpers/chrome-stub-sw-load.js`: loads the service worker against it.
- `helpers/mp4.js`: MP4 box builders.
- `helpers/queue-fixture.js`: fakes for the queue tests.
- `helpers/sources-fixture.js`: fixtures for the card tests.
- `e2e/`: end-to-end tests; see `test/e2e/README.md`.

---

## Limitations & Scope

**Will NOT work without ongoing maintenance:**

- **YouTube ciphered streams** — Implementing this requires re-implementing yt-dlp's JS decipher pipeline (downloading `base.js`, parsing the signature function, running it in a sandboxed VM). Out of scope. The extension *detects* ciphered streams and shows an amber badge with a note to use yt-dlp.
- **DRM-protected content** (Widevine, PlayReady, FairPlay) — Cannot be downloaded by any browser extension. The decryption keys never leave the trusted execution environment.
- **Authenticated / cookie-gated HLS** — Segment requests that require session cookies may fail if the offscreen document's fetch context does not share the page's cookie jar.
- **Live streams** — A live DASH manifest is placed by its clock (`availabilityStartTime`) against your computer's clock, one piece behind the newest, so a clock more than one piece off can miss pieces. Live DASH with SegmentBase (one growing file) can't be recorded. A browser restart or crash mid-recording loses the part in progress (parts already saved are kept). Ads a site stitches into the stream are recorded too.
- **Long names on an encrypted home folder (Linux)** — eCryptfs, which some older Ubuntu installs use for the home folder, allows shorter file names than other disks. A long title in a non-Latin script may open a Save dialog or fail to save there; a shorter name fixes it.

---

## Privacy

- The extension only talks to the servers the page itself loads (or names in its scripts) video from: it reads detected HLS playlists and DASH (`.mpd`) manifests, and playlists the page names in its own scripts (to list qualities), asks for the first byte of file links found in the page (to skip ones that are really web pages, and to show their size), fetches the first few MB of a file (plus its index when that sits at the end of the file, up to 8 MB) or the first segment of a stream to make a preview frame for cards the site gives no thumbnail — only while the popup is open — and downloads what you click. Nothing goes anywhere else.
- Many video servers refuse requests without the site's `Referer` (HTTP 412/403). For each detected video host, a `declarativeNetRequest` session rule sets `Referer` to the page's origin (what a browser sends anyway) on the extension's **own** requests only — never on your normal browsing. Those rules can't reach `chrome.downloads` (a browser limit), so direct files those servers refuse are fetched in the offscreen document instead, then saved; for the rest of the session, that host's files go there first.
- ffmpeg.wasm runs **entirely locally** in the offscreen document — no data is sent to any external service.
- The optional yt-dlp helper runs only when you click **Download with yt-dlp**; yt-dlp then talks to YouTube itself. Your youtube.com cookies are read only when you click **Use my sign-in**.
- No analytics, telemetry, or third-party scripts are included.
- `chrome.storage.local` (settings and download history) and `chrome.storage.session` (capture cache) are used. No data leaves the browser.

---

## Troubleshooting

**Badge shows a number but the popup list is empty**
: Reload the popup. The service worker may have woken from idle and the in-memory capture store was re-populated from session storage just after the popup queried it. Click the ⟳ refresh button.

**HLS download starts but progress stalls at 0%**
: The offscreen document could not load ffmpeg.wasm. Verify the four `vendor/ffmpeg/` files (including `814.ffmpeg.js`) are present and match the expected filenames. ffmpeg.wasm runs in the offscreen page, so check its console: while the download is running, open `chrome://extensions` and click `offscreen.html` under the extension's **Inspect views** (in Firefox, **Inspect** the add-on at `about:debugging`).

**An HLS video is missing, or shows "Couldn't read this stream"**
: The playlist couldn't be fetched (it may need cookies or have expired), so it's hidden as junk. Play the video again, then use **No video? → Force detection**, or click "N hidden — show".

**Downloaded MP4 file is corrupt or won't play**
: This can happen if some HLS segments failed to download (network error). Re-download with a lower concurrency setting (try 1–2). Also check that ffmpeg-core.wasm is the correct file for your ffmpeg-core.js version.

**Amber badge / "🔒 Locked by the site"**
: Every detected stream is locked (YouTube ciphered, encrypted HLS, DRM-protected DASH). For YouTube, Use [yt-dlp](https://github.com/yt-dlp/yt-dlp) (`yt-dlp <URL>`) to download these.

---

## Development

No build step is required. Edit any `.js` file and reload the extension at `chrome://extensions` (click the ↺ reload icon next to the extension).

To make the store packages, run `npm run build` (or `npm run build -- edge` for one browser). It writes `dist/<browser>/`, which loads unpacked, and `dist/video-downloader-<browser>-<version>.zip` for the store, from the same source. The source folder loads in Chrome and Edge as it is; Firefox needs `dist/firefox` (load it at `about:debugging` > This Firefox > Load Temporary Add-on, picking its `manifest.json` or the zip). Its manifest runs the background in an event page (`background/background.html`), since Firefox has no extension service workers, and `background/offscreen-host.js` puts the offscreen page in a hidden iframe there, since Firefox has no `offscreen` API. Only the extension's own folders, `manifest.json` and `LICENSE` go in; tests, docs and `node_modules` stay out. The ffmpeg.wasm files must be in `vendor/ffmpeg/` first.

**Manual smoke test checklist:**

- [ ] Open a page with a direct `.mp4` link; verify badge increments and Download works.
- [ ] Open a public HLS test stream (e.g. Apple's `bipbop_4x3` sample); verify quality picker, progress bar, and final MP4.
- [ ] Open a Vimeo public video; verify extractor badge and download.
- [ ] Open a YouTube video; verify uncipered streams appear and ciphered streams show amber badge.
- [ ] Verify settings save and reload correctly across popup open/close.

---

### Tests

```sh
npm test        # unit tests (node --test), no install needed
npm i           # once: dev-only playwright-core for the end-to-end tests
npm run e2e     # loads the extension in Playwright's Chromium against a local HLS fixture
npm run test:linux   # both suites on Ubuntu 24.04 in Docker; without Docker, it says how to run them in WSL
```

All of them need Node 22.2 or newer (`npm run build` alone also accepts Node 20.15 and later 20.x).

To run the end-to-end tests in another browser, set `E2E_BROWSER` (`edge`, `firefox`, or a path to the browser), and set `E2E_EXT=dist/edge` to test a built folder. Firefox runs over WebDriver BiDi (Firefox 138+), with no Playwright download:

```powershell
$env:E2E_BROWSER = 'edge'; $env:E2E_EXT = 'dist/edge'; npm run e2e     # Windows (PowerShell)
```

```sh
E2E_BROWSER=edge E2E_EXT=dist/edge npm run e2e     # Linux
```

`npm run e2e` needs a Playwright Chromium build (`npx playwright-core install chromium`) and `ffmpeg`/`ffprobe` on PATH; it skips with a message if any is missing. See `test/e2e/README.md`.

To run everything on Linux without Docker (on Ubuntu 24.04, also inside WSL), from the repository root:

```sh
sudo bash test/linux/setup-ubuntu.sh   # once: ffmpeg, Firefox, Node and Chromium; add --dry-run to only see the commands
bash test/linux/run.sh                 # unit tests, build, then end-to-end in Chromium and Firefox
```

From Windows, put `wsl -d Ubuntu-24.04 -u root --` in front and leave out `sudo`. `run.sh` tests a copy on Linux's own disk, so it also works on a Windows folder.


## Credits

- [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) — WebAssembly port of FFmpeg, used for HLS muxing. Bundled LGPL/GPL components; see NOTICE in LICENSE file.
- Inspired by [yt-dlp](https://github.com/yt-dlp/yt-dlp) for the site-extraction approach and honest scope limits.

---

## License

MIT — see [LICENSE](./LICENSE).
