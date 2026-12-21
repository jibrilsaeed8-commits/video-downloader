# Backlog — saved for later

Ideas and open items. Each one needs its own design before it is built. What is
already done is in the git log.

## Planned features

Next: Linux (below), after the browser store steps that are still open.

### Browsers and Linux

The extension runs on Chrome, Edge and Firefox (see the README's supported
browsers table), tested on Windows only. Opera is not tested: the owner won't
install it. The build still writes `dist/opera` and the e2e run still accepts
`E2E_BROWSER=opera`.

**Open: Microsoft Edge**
- *Check* that ffmpeg.wasm still runs with Edge's "enhanced security" mode on,
  since that mode turns off the JIT for sites. This is a manual check in the
  owner's own Edge.
- Publish to Edge Add-ons: listing, screenshots, privacy text.

**Open: Firefox**
- AMO signing and listing. Its review asks for the source of bundled libraries
  (ffmpeg.wasm), and its policy on site downloaders must be read before
  submitting.
- Check a Firefox older than 138 (the e2e driver needs 138; the add-on asks for
  128).

**Open: Linux**
- The extension has no Windows-only code: download paths use `/`, filenames are
  sanitised for the strictest system (Windows) and stay valid on Linux. What
  needs work is testing and setup.
- Run the unit and e2e suites on Linux (Ubuntu): the e2e harness already looks
  in `~/.cache/ms-playwright`. It needs `ffmpeg` and `ffprobe` with libx264 and
  AAC on the PATH, and headless Chromium may need `--no-sandbox` in containers.
- *Check* Snap and Flatpak browsers (Ubuntu's Chromium and Firefox are Snaps):
  their sandboxes limit where downloads may be saved, so test the download
  folder setting and the "Saving recording" path there.
- Notifications through the desktop's notification service: check they appear
  and that clicking one opens the file.
- Add a `.gitattributes` with `* text=auto eol=lf`, so a checkout on Linux and
  Windows gives the same line endings (git warns about CRLF on Windows today).
- Optional: a CI job (GitHub Actions on `ubuntu-latest`) that runs both suites,
  once the repository has a remote.

## Code review and refactoring (2026-12-13)

Full review: `docs/reviews/2026-12-13-REVIEW.md` (commit aa68e3e, 43 files).
It found 1 critical, 12 warnings and 17 info items, plus 9 refactoring targets.
The critical and warning items are fixed; the info items and the refactoring
targets below are open.

**Done well (keep these when refactoring):** the popup sends only ids, never URLs
or filenames; the service worker checks who sent each message; the queue is
serialised and backed by storage; modules take their I/O as parameters, so tests
can drive them; filenames are sanitised; the popup DOM is built without
innerHTML; the parsers are written for hostile input; blob URLs are revoked on
every path.

**Refactor (no behaviour change; the e2e suite must stay 26/26):**
1. Split `service_worker.js` (804 lines) into capture store, frames, offscreen
   client, popup API and a router.
2. Split `sources.js` (669 lines): move the HLS/DASH/MP3 option builders and the
   merges into their own modules, and remove the duplicated MP3 builders.
3. Split `mpd-parser.js` into tokenizer, reader and piece matcher, and move both
   parsers to `shared/`.
4. Give `offscreen.js` a handler table like the service worker's, and delete the
   dead `hls.probe` handler.
5. Move live parts and history out of `downloads.js`.
6. Share the duplicated helpers: `sendEntry` and the JSON helpers (YouTube and
   Vimeo), `abortError`, `hostOf`, and the one-byte Range probe.
7. Rename `hls*` names that also cover DASH, file and live jobs.
8. Keep test-only hooks out of release builds: `debugLivePartLimits`, the popup
   `?tab=` parameter, `message.tabId` and `portCount`.
9. Fix style drift: `var` and ES5 functions in two files, and a redundant
   `'use strict'`.

The 17 info items (dead code, small leaks, comment drift) are in the review file.

The 17 info items (dead code, small leaks, comment drift) are in the review file.

## Known issues

None open beyond the code review above.
