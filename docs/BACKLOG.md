# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

Next: other browsers, then Linux (below).

- Done on 2026-12-13 (branch `backlog-finish`), the live stream follow-ups:
  - **Live DASH** is recorded. `mpdLiveSegments` places a numbered template by the
    manifest clock (`availabilityStartTime`, one piece behind the newest for clock
    skew, inside `timeShiftBufferDepth`), or reads a SegmentTimeline; the newest
    period is used; a manifest that turns static ends the recording.
  - **Audio-only live streams** (radio) record as M4A, and **Record as MP3** records
    any live stream's sound as MP3 parts.
  - **Record from the start of the DVR window**: a setting, off by default.

### Other browsers, then Linux (planned 2026-12-13)

When planned, the extension targeted Chrome only (`minimum_chrome_version` 111)
and had been tested only on Windows. Order: shared groundwork, then Edge and Opera
(Chromium, small), then Firefox (large), then Linux. Each step ends with the
unit suite and the e2e suite green on the browser it adds. Items marked
*check* are believed true but must be confirmed before the design is written.

**1. Groundwork (all browsers)**
- A small build script that writes one folder per browser (`dist/chrome`,
  `dist/edge`, `dist/opera`, `dist/firefox`) from the same source, with that
  browser's manifest fields, and zips each one for its store. The source stays
  loadable unpacked in Chrome as it is today.
- The e2e harness takes the browser to drive from an environment variable
  (Chrome for Testing by default, or a path to Edge or Opera), instead of only
  Playwright's own Chromium.
- One short "supported browsers" table in the README.
- *Done 2026-12-14:* `npm run build` (`scripts/build.mjs`) writes `dist/chrome`,
  `dist/edge` and `dist/opera` with a store zip each; the three manifests are
  the same today. The e2e run takes `E2E_BROWSER` (`edge`, `opera` or a path)
  and `E2E_EXT` (a built folder). The README has the table. Branded Chrome 137+
  ignores `--load-extension`, so Chrome e2e runs need Chrome for Testing.

**2. Microsoft Edge (Chromium)**
- Expected to work unchanged: Edge has every API the extension uses, including
  `offscreen` (*check* the version, then set the minimum).
- Run the full e2e suite on Edge.
- *Check* that ffmpeg.wasm still runs with Edge's "enhanced security" mode on,
  since that mode turns off the JIT for sites.
- Publish to Edge Add-ons: listing, screenshots, privacy text.
- *Done 2026-12-14:* Edge 159 loads `dist/edge` and passes the e2e suite
  (25/25), so no Edge-only code or manifest change is needed. Still open: the
  enhanced-security check (a manual one, in the user's own Edge), and the store
  listing.

**3. Opera (Chromium)**
- Expected to work as Chromium, but *check* that Opera exposes
  `chrome.offscreen` and `declarativeNetRequest` session rules. If it doesn't
  have `offscreen`, it needs the same fallback as Firefox (below).
- Run the e2e suite against an Opera binary; also try Opera GX.
- Publish to Opera add-ons (manual review).
- *Dropped 2026-12-14:* the owner won't install or test Opera. The build still
  writes `dist/opera` and the e2e run still accepts `E2E_BROWSER=opera`, but
  Opera is listed as not tested.

**4. Firefox (the large one)**
- Background: Firefox MV3 runs an event page (`background.scripts`), not a
  service worker. The manifest can carry both keys: each browser uses its own
  and ignores the other (*check* the minimum versions for that).
- No `offscreen` API. Firefox's event page has a DOM and can start Workers, so
  the offscreen code (ffmpeg.wasm, segment fetches, blob URLs) can run in the
  background page itself, or in a hidden extension page. Hide this behind a
  small "offscreen host" module both builds use. *Check* that a long ffmpeg job
  or a live recording keeps the event page alive; if not, keep a port open
  while a job runs.
- `sender-check.js` assumes the sender is the service worker's URL: allow the
  event page's URL in the Firefox build.
- Referer: *check* whether Firefox's `downloads.download` accepts a `Referer`
  header, and whether DNR `initiatorDomains` matches Firefox's `moz-extension`
  UUID. If the header works, the Referer limit noted above goes away on
  Firefox.
- Namespace: the code calls `chrome.*` with promises. *Check* Firefox's
  promise support there; otherwise use `browser.*` through one small shim.
- Manifest: `browser_specific_settings.gecko` (an add-on id and
  `strict_min_version`, about 128 for MAIN-world content scripts and
  `storage.session`).
- Tests: Playwright can't load Firefox extensions, so the Firefox e2e run
  needs `web-ext` with Selenium/geckodriver, or a smaller manual checklist at
  first.
- Store: AMO signing and review. Its review asks for the source of bundled
  libraries (ffmpeg.wasm), and its policy on site downloaders must be read
  before submitting.
- *Done 2026-12-14:* `npm run build` writes `dist/firefox`. Its manifest runs
  the background module in `background/background.html` (an event page),
  drops `offscreen` and `minimum_chrome_version`, and adds the gecko id
  `video-downloader@extension`, `strict_min_version` 128.0 and
  `data_collection_permissions: none`. `background/offscreen-host.js` uses
  `chrome.offscreen` where it exists and a hidden iframe in the event page
  where it doesn't; the offscreen page's sender check accepts the event page.
  Checks answered: `chrome.*` with promises works as is; a job keeps the event
  page alive (the whole suite passes with the idle timeout cut to 5 s); the
  DNR Referer rules work once `initiatorDomains` holds the moz-extension UUID
  (the URL host) rather than `runtime.id`. Firefox's own player can't open
  ProRes, so the card's duration and size now come from the file's index
  (`movieInfo` in `offscreen/mov-head.js`), which also fixes the ProRes
  quality label in Chrome. Tests: `test/e2e/bidi.cjs` drives Firefox over
  WebDriver BiDi and runs all 25 cases, 25/25 on Firefox 162.
- *Open:* AMO listing and review, and a check on a Firefox older than 138
  (the e2e driver needs 138; the add-on asks for 128).

**5. Linux**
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
- *In progress 2026-12-14, on branch `linux` (not merged):*
  - Done: `.gitattributes` (`* text=auto eol=lf`; the repository already held
    LF, so no file changed). `test/linux/` holds a Dockerfile (Playwright's
    Ubuntu 24.04 image `mcr.microsoft.com/playwright:v1.66.0-noble`, plus
    ffmpeg and Firefox from Mozilla's apt repository) and `run.sh` (unit
    suite, then e2e in Chromium and in Firefox). `npm run test:linux` builds
    the image and runs it with the repository mounted at `/ext`.
  - Not run yet: Docker Desktop on the dev PC won't start. Its backend exits
    with `remove ...\AppData\Local\Docker\run\dockerInference: The file
    cannot be accessed by the system`, also for a socket file it had just
    made, so Windows' Unix-socket support itself is stuck (Error 1920 on
    every delete, also with fsutil). Two folders were renamed while trying:
    `%LOCALAPPDATA%\Docker\run-stale` and
    `%LOCALAPPDATA%\docker-secrets-engine-stale`. Docker's data disk
    (`docker_data.vhdx`) is still there.
  - Next: restart Windows; delete the broken `Docker\run\dockerInference`
    file and both `-stale` folders; start Docker Desktop; run
    `npm run test:linux` (first run downloads the image, about 1-2 GB, plus
    ffmpeg and Firefox). If Docker still fails after a restart, use a plain
    WSL Ubuntu instead (`wsl --install -d Ubuntu-24.04`, about 400 MB; it asks
    for a Linux user name and password) and run `test/linux/run.sh` there
    after installing Node, ffmpeg, Firefox and Playwright's Chromium.
  - Still manual, on a real Linux desktop: Snap/Flatpak download folders and
    desktop notifications (both above).

## Code review and refactoring (2026-12-13)

Full review: `docs/reviews/2026-12-13-REVIEW.md` (commit aa68e3e, 43 files).
It found 1 critical, 12 warnings and 17 info items, plus 9 refactoring targets.
The items below were checked against the code. Fix the first group before the
refactor, each with a failing test first.

**Done well (keep these when refactoring):** the popup sends only ids, never URLs
or filenames; the service worker checks who sent each message; the queue is
serialised and backed by storage; modules take their I/O as parameters, so tests
can drive them; filenames are sanitised; the popup DOM is built without
innerHTML; the parsers are written for hostile input; blob URLs are revoked on
every path.

**Fixed on 2026-12-13 (branch `review-fixes`), each with a test that failed first:**
- CR-01: a capture from a public page that points at a local or private address
  is dropped, and the file check sends no cookies.
- WR-01 / WR-02: Referer rules match only requests the extension starts, and a
  host a running download uses keeps its Referer until the download ends.
- WR-03 / WR-04: a content script can't name another tab, and the offscreen page
  takes messages only from the service worker.
- WR-05: a stream request with no data for 30 s is retried, and probes give up
  after 20 s.
- WR-06 / WR-07: the fallback download goes to a disk-backed Blob every 64 MB,
  MP3 sources stop at 1.5 GB, and HLS/DASH downloads estimated above 1.5 GB ask
  first (DASH too, which closes IN-09).
- WR-08: a DASH quality listing more than 200,000 pieces is refused. It used to
  crash the page by running out of memory.
- WR-09: a live stream that restarts its numbering keeps recording, and a video
  init change starts a new part.
- WR-10: Copy URL gives the manifest address on DASH options.
- WR-11: a save cut off by a service-worker restart is picked up on start-up.
- WR-12: a failed history write no longer stops the notification or the queue.

**Found while fixing, done on 2026-12-13 (branch `backlog-finish`):**
- **Referer never reaches chrome.downloads.** This is a browser limit: session
  rules don't apply to browser downloads, and `chrome.downloads` refuses a
  `Referer` header. A host whose file only downloaded through the offscreen
  fetch is now remembered for the session, so its next files skip the doomed
  browser try. Those files still pass through the extension.
- **Separate live audio whose init changes mid-part** now ends the part at the
  audio's change time, so new audio pieces always play with their own init.

**Refactor (no behaviour change; the e2e suite must stay 22/22):**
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

## Known issues

None open beyond the code review above.

- Fixed on 2026-12-13 (branch `dash-fixes`), found testing DASH on the dash.js
  reference player: DASH pieces named like files (`.m4v`) showed as many FILE cards;
  DASH cards had no video-frame thumbnail; the progress text read "301 MB of 320 B".
- Fixed on 2026-12-13: only the playing HLS quality listed; extra YouTube FILE cards —
  see `docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`.
