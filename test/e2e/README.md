# End-to-end tests

`npm run e2e` loads the unpacked extension into Playwright's Chromium and drives the real popup against a local HLS fixture. It's dev-only: the extension itself has no npm dependencies.

## Requirements

- Node 22.2 or newer (the Firefox driver uses Node's own `WebSocket`)
- `npm i` (installs the dev dependency `playwright-core`)
- A Playwright Chromium build: `npx playwright-core install chromium`. On Ubuntu or Debian, `npx playwright-core install --with-deps chromium` also installs the system libraries it needs, which a small install or WSL doesn't have.
- `ffmpeg` and `ffprobe` on PATH, with the encoders libx264, aac, prores, pcm_s16le and libmp3lame. Ubuntu's and Debian's package has them all. Fedora's own `ffmpeg-free` has no libx264: install the full `ffmpeg` from RPM Fusion.

If any of these is missing, the run prints `SKIP e2e: …` and exits 0. With `E2E_REQUIRED=1` it exits 1 instead, and also when no case ran at all (`E2E_ONLY` names only numbers that don't exist), so a run that has to happen can't pass without testing; `test/linux/run.sh` sets it.

## On Linux

`test/linux/setup-ubuntu.sh` installs all of the above except `npm i` on Ubuntu 24.04, and `test/linux/run.sh` runs the unit tests and these cases in Chromium and Firefox (see the main README). By hand it is `npm run e2e` as on Windows: the run finds the script's Chromium in `/ms-playwright` when your home folder has none. There is one exception:

A Snap browser (Ubuntu's own Firefox and Chromium) has a private `/tmp`, so it can't see the profile, add-on and download folders of the run, and the run skips. Use Mozilla's deb package, or put the temporary files in a folder in your home folder that is not hidden:

```sh
mkdir -p ~/vdl-e2e && TMPDIR=$HOME/vdl-e2e E2E_BROWSER=firefox npm run e2e
```

Both Snaps pass all cases this way (2026-12-24, in WSL, as an ordinary user).

## Choosing the browser and the folder

- `E2E_BROWSER=edge` drives Microsoft Edge, `E2E_BROWSER=firefox` drives Firefox, `E2E_BROWSER=opera` drives Opera (then Opera GX), each from its usual install folder. Any other value is a path to a browser binary (Firefox when its file name says so). Unset, the run uses Playwright's Chromium. `browser.cjs` holds the list of install folders.
- Firefox is driven by `bidi.cjs` over WebDriver BiDi, since Playwright can't load Firefox add-ons. It offers the part of Playwright's API the cases use, so the same 27 cases run there. It needs Firefox 138 or later. It installs a temporary copy of the add-on with the Firefox manifest and a blank `e2e-helper.html` page, which stands in for the service worker when a case reads extension storage. `E2E_FF_IDLE_MS=5000` (Firefox only; unset or 0 keeps Firefox's own 30 s) shortens the event-page idle timeout, to check that long jobs keep the background alive.
- Branded Google Chrome 137 and later ignores `--load-extension`, so to test in Chrome, pass the path to a Chrome for Testing build.
- `E2E_EXT=dist/edge` loads a folder made by `npm run build` instead of the source folder, to check the package the store gets.
- `E2E_ONLY=25` runs only case 25 (`"25,7"` for several). The number is the part of the case name before the first dot, so `3b` works too.

The run prints the browser and folder it used on its first line.

## What it does

- `fixture.cjs` generates the test media once with ffmpeg into `vdl-e2e-fixture-v13` in the OS temp folder and serves it on `127.0.0.1:8765`. Its pages:
  - `/index.html`: a 30 s master playlist with 360p and 720p video-only variants plus a separate audio rendition;
  - `/short.html`: a 5 s clip;
  - `/flaky.html`: a playlist that fails twice before it works;
  - `/nonvideo.html`: a `<video>` whose ".mp4" address serves a web page, next to a real stream;
  - `/strict.html` and `/strict/…`: everything under `/strict/` answers 412 unless the Referer is the fixture's origin;
  - `/multiq.html`: one playlist fetched, other qualities named only in an inline script;
  - `/dash.html`: a 30 s MPEG-DASH stream (360p, 720p, AAC audio);
  - `/live.html` and `/livedash.html`: live HLS and live DASH streams that advance every 2 s, ended by `/live-end?id=…`;
  - `/mov.html`: two QuickTime files (H.264 with the index at the end, and ProRes);
  - `/names.html`: a direct file and a stream under a long title that browsers used to refuse as a file name;
  - `/vertical.html`: one fMP4 playlist with no master, portrait, no sound;
  - pages for DASH pieces named like files, UI sounds played through `<audio>`, and a dubbed audio track.

  Segments are delayed 150 ms each, so downloads take a couple of seconds.
- `harness.cjs` holds what the cases share: the skip, `check` and `expect` helpers, the `E2E_ONLY` filter, and `start()`, which checks the prerequisites, starts the fixture server and the browser with the extension loaded, and returns the environment the cases use. It opens the popup as `popup/popup.html?tab=<tabId>` (the `?tab=` parameter points it at the test page's tab).
- `cases/` holds the cases, one file per area: `download.cjs` (1, 2, 3, 3b), `detection.cjs` (4–8, 11, 17), `media.cjs` (9, 10, 18, 25, 26), `hiding.cjs` (14, 16), `dash.cjs` (12, 13), `live.cjs` (19–24) and `names.cjs` (27).
- `selector.cjs` provides the Playwright-style text selectors for the Firefox driver.
- `run.cjs` starts the harness, loads the case files and runs these 27 cases, in this order. The order matters because cases share the master tab and the recording state, and the numbers stay as they are because `E2E_ONLY` uses them:
  - 1. separate-audio master: default 720p, MP4 with video + audio
  - 2. popup closed mid-download keeps progress
  - 3. clear list mid-download → Downloads strip, still completes
  - 3b. Cancel button survives progress updates and stops the job
  - 4. all-ciphered source renders as a locked card
  - 5. junk filter hides a 5 s clip, "1 hidden" shown
  - 6. Force detection re-probes a stream that failed
  - 7. CDN that needs the page Referer: one merged HLS card + MP4 file both download
  - 8. a ".mp4" link that serves a web page gets no card
  - 9. MP3: picked from the stream list, and "Download as MP3" on a file
  - 10. cards with no site preview get a frame of the video (file + HLS)
  - 25. MOV files: a preview frame even with the index at the end or ProRes; the quality shows
  - 26. one fMP4 playlist with no master: its quality shows, no MP3 rows without sound, and it downloads
  - 11. qualities named in the page script join the stream card
  - 12. DASH: qualities listed, MP4 with video + audio, MP3
  - 14. a card hidden after "N hidden" was clicked still hides
  - 16. hiding works while downloads run: hide, reveal, hide again
  - 17. UI sounds played through <audio> get no FILE cards
  - 18. a dubbed audio track is an MP3 row (no M4A), fits the popup, and downloads as MP3
  - 13. DASH pieces named like files (.m4v) get no FILE cards; the DASH card gets a frame
  - 19. live stream: Record, Stop, one MP4 with video + audio starting at 0:00
  - 20. the stream ending saves the recording on its own
  - 21. a part limit saves the recording in parts
  - 23. live DASH: Record, Stop, one MP4 with video + audio
  - 24. Record as MP3 saves a live stream as an MP3
  - 22. a stream download finishes while a recording runs
  - 27. a long, hostile title still names a direct file and a stream

The run exits 1 if any case fails.
