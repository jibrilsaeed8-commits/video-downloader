# End-to-end tests

`npm run e2e` loads the unpacked extension into Playwright's Chromium and drives the real popup against a local HLS fixture. It's dev-only: the extension itself has no npm dependencies.

## Requirements

- `npm i` (installs the dev dependency `playwright-core`)
- A Playwright Chromium build: `npx playwright-core install chromium`
- `ffmpeg` and `ffprobe` on PATH

If any of these is missing, the run prints `SKIP e2e: …` and exits 0.

## Choosing the browser and the folder

- `E2E_BROWSER=edge` drives Microsoft Edge, `E2E_BROWSER=firefox` drives Firefox, `E2E_BROWSER=opera` drives Opera (then Opera GX), each from its usual install folder. Any other value is a path to a browser binary (Firefox when its file name says so). Unset, the run uses Playwright's Chromium. `browser.cjs` holds the list of install folders.
- Firefox is driven by `bidi.cjs` over WebDriver BiDi, since Playwright can't load Firefox add-ons. It offers the part of Playwright's API the cases use, so the same 25 cases run there. It needs Firefox 138 or later. It installs a temporary copy of the add-on with the Firefox manifest and a blank `e2e-helper.html` page, which stands in for the service worker when a case reads extension storage. `E2E_FF_IDLE_MS=5000` shortens Firefox's 30 s event-page idle timeout, to check that long jobs keep the background alive.
- Branded Google Chrome 137 and later ignores `--load-extension`, so to test in Chrome, pass the path to a Chrome for Testing build.
- `E2E_EXT=dist/edge` loads a folder made by `npm run build` instead of the source folder, to check the package the store gets.
- `E2E_ONLY=25` runs only case 25 (`"25,7"` for several).

The run prints the browser and folder it used on its first line.

## What it does

- `fixture.cjs` generates the test media once with ffmpeg into `%TEMP%/vdl-e2e-fixture-v3` and serves it on `127.0.0.1:8765`:
  - a 30 s master playlist with 360p and 720p video-only variants plus a separate audio rendition;
  - a 5 s clip;
  - a playlist that fails twice before it works;
  - `/strict/…`: everything there answers 412 unless the Referer is the fixture's origin.

  Segments are delayed 150 ms each, so downloads take a couple of seconds.
- `run.cjs` opens the popup as `popup/popup.html?tab=<tabId>` (the `?tab=` parameter points it at the test page's tab) and checks:
  1. the master card defaults to 720p and downloads an MP4 with both video and audio;
  2. closing and reopening the popup mid-download keeps the progress;
  3. clearing the list mid-download moves the job to the Downloads strip, and it still completes;
  3b. the Cancel button stays put while progress updates (no rebuild under the pointer) and stops the job, with no file saved;
  4. a source whose formats are all ciphered renders as a locked card;
  5. the junk filter hides the 5 s clip and shows "1 hidden";
  6. Force detection re-probes a playlist that failed;
  7. a server that answers 412 without the page's Referer (like some real video CDNs): its two one-quality playlists show as one card with 360p and 720p, and both the HLS stream and a direct MP4 download;
  8. a `<video>` whose ".mp4" address serves a web page gets no card and isn't counted as hidden.

The run exits 1 if any case fails.
