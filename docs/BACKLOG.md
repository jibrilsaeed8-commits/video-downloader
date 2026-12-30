# Backlog — saved for later

Ideas and open items. Each one needs its own design before it is built. What is
already done is in the git log.

## Planned features

Next: the browser store steps that are still open (below).

### Subtitles: what is left

HLS WebVTT and single-file DASH subtitles can be saved. Not yet:
- DASH subtitles delivered in pieces, and subtitles packed in MP4 (`wvtt`,
  `stpp`) in HLS or DASH;
- subtitle tracks of live streams, and of sites that have no manifest
  (YouTube captions, `<track>` elements);
- putting the subtitles inside the downloaded video.

### Browsers and Linux

The extension runs on Chrome, Edge and Firefox (see the README's supported
browsers table), tested on Windows and on Ubuntu 24.04. Opera is not tested: the owner won't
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

Both suites pass on Ubuntu 24.04 (`test/linux/`, see the README's Tests
section), in the ordinary and the Snap builds of Chromium and Firefox. Downloads,
notifications and clicking one to show the file also work in the Flatpak builds,
against a stand-in for the desktop's notification service and file manager. Left:
- *Check* once on an ordinary Ubuntu desktop, where Snap's folder limits are
  enforced: a download with a subfolder set, and a live recording, in the Snap
  Firefox and Chromium.
- *Check* the popup on Wayland. The limit on its height was measured on X11.
- Optional: a CI job (GitHub Actions on `ubuntu-latest`) that runs
  `test/linux/setup-ubuntu.sh` and `test/linux/run.sh`, once the repository has
  a remote.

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

**Refactor, still open (no behaviour change; the e2e suite must stay 27/27).**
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
