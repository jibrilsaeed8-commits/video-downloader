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
The critical and warning items are fixed. Most refactoring targets are done;
what is left is listed below. Of the 17 info items, 12 are open and IN-04 is open
only for `portCount`; the review file marks which are done.

**Done well (keep these when refactoring):** the popup sends only ids, never URLs
or filenames; the service worker checks who sent each message; the queue is
serialised and backed by storage; modules take their I/O as parameters, so tests
can drive them; filenames are sanitised; the popup DOM is built without
innerHTML; the parsers are written for hostile input; blob URLs are revoked on
every path.

**Refactor, still open (no behaviour change; the e2e suite must stay 26/26).**
The numbers are the review's:
- 3: the playlist and manifest parsers still live in `offscreen/`, although the
  service worker imports them. The review suggested a `shared/` folder, which
  `scripts/build.mjs` would also have to ship.
- 2: `finish()` in `background/sources.js` was not renamed; `background/queue.js`
  has an unrelated `finish()`.
- 6: `background/sources.js` and `background/queue-offscreen-hosts.js` still
  have their own `hostOf` (they differ from the one in
  `offscreen/http-helpers.js`), and the one-byte Range request is made in both
  `background/file-check.js` and `offscreen/job-stream.js`.
- 7: the `hls.*` message names, `reconcileHls` and `HLS_LOST_GRACE_MS` also cover
  DASH, file and live jobs. Changing the message strings changes the protocol.
  The `hls` / `hlsInfo` probe results (`background/sources.js`, filled in
  `background/tab-state.js`) also hold DASH info. `pathOf` means the pathname in
  `background/capture-classify.js` but host and path in
  `background/source-merge.js`.
- 8: keep test-only hooks out of release builds: `debugLivePartLimits`, the popup
  `?tab=` parameter, `message.tabId` and `portCount`.
- 9: `background/filename-core.js` and `offscreen/m3u8-parser.js` still use `var`.

## Known issues

Open: the info items and refactoring targets above.

### Known small issues

Found during the refactor and deliberately not fixed:
- The popup request router (`background/messages.js`) looks a handler up with
  `handlers[type]` on a plain object, so an inherited name such as
  `constructor` is treated as a handler. Only the extension's own popup can send
  it.
- The YouTube and Vimeo extractors' `sendEntry` (`content/extractor-util.js`)
  has no `.catch` on its `sendMessage` promise.
