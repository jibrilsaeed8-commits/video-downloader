# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

### Live stream follow-ups
Live HLS recording shipped on 2026-12-13 (`docs/superpowers/specs/2026-12-13-live-recording-design.md`):
Record / Stop, MP4 parts every 30 min or 1 GB. Left out of that first version:
- **Live DASH** (`type="dynamic"`): needs the manifest clock (`availabilityStartTime`,
  `$Number$` from wall time) to find the live edge. Locked today.
- **Audio-only live streams** (radio) and MP3 recording of a live stream. Locked today.
- **Record from the start of the DVR window** instead of the live edge.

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

**Fix first (bugs and security):**
- **CR-01:** any page can make the extension send a GET request with the user's
  cookies to any URL, intranet included. The route is a forged `vdl-hook`
  postMessage or a `<video src>`, then `checkFile` with `credentials: 'include'`
  (`content/content.js:146`, `background/file-check.js:27`). The page can't read
  the answer, but the request bypasses CORS and Private Network Access. Fix:
  omit credentials, or only check URLs that look like media, and skip private
  addresses.
- **WR-05:** ordinary HLS/DASH downloads and the service-worker probes have no
  fetch timeout. One stalled request holds the ffmpeg lock and blocks every other
  stream, MP3 and live-part job.
- **WR-08:** a SegmentTimeline `@r` or duration-template expansion has no upper
  limit (`offscreen/mpd-parser.js:393-415`). A hostile `.mpd` can hang the
  offscreen page during a thumbnail grab.
- **WR-12:** if the history write fails (storage quota), `finish()` skips the
  notification and never starts the next queued job (`background/downloads.js:191-218`).
- **WR-01 / WR-02:** the Referer rule uses `tabIds:[-1]`, and there is one rule
  per host that any tab can replace mid-download, which risks a 403 partway
  through.
- **WR-03 / WR-04:** `addCapture` trusts `message.tabId`, and the offscreen page
  doesn't check who sent a message.
- **WR-06 / WR-07:** the fallback fetch for refused direct files, and the HLS/DASH
  pieces in ffmpeg's memory filesystem, have no size limit.
- **WR-09:** a live stream whose sequence numbers reset, or whose init segment
  changes, isn't handled.
- **WR-10:** "Copy URL" copies `undefined` on DASH options.
- **WR-11:** a job can stay stuck in `saving` after a service-worker restart.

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
