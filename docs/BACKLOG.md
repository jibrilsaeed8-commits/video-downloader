# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

None open.

- Done on 2026-12-13 (branch `backlog-finish`), the live stream follow-ups:
  - **Live DASH** is recorded. `mpdLiveSegments` places a numbered template by the
    manifest clock (`availabilityStartTime`, one piece behind the newest for clock
    skew, inside `timeShiftBufferDepth`), or reads a SegmentTimeline; the newest
    period is used; a manifest that turns static ends the recording.
  - **Audio-only live streams** (radio) record as M4A, and **Record as MP3** records
    any live stream's sound as MP3 parts.
  - **Record from the start of the DVR window**: a setting, off by default.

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
