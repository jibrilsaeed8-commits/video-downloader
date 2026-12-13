# Live stream recording — design

Date: 2026-12-13
Status: draft, builder-checked, waiting for approval

## Intent

Live streams are the last kind of video the extension can see but not save.
Today a live HLS playlist (no `#EXT-X-ENDLIST`) or live DASH manifest
(`type="dynamic"`) gets a locked card: "Live streams aren't supported yet."
The user wants to record live streams with the same one-click feel as the rest
of the extension: press a button, walk away, get normal video files.

## Goals

- A live HLS card is no longer locked. It shows its qualities and a
  **● Record** button instead of Download.
- Recording runs in the background. It keeps going with the popup closed and
  with the stream's tab closed.
- The recording starts at the live edge, with up to the last 30 seconds of
  pieces the playlist already lists.
- While recording, the card reads `● Recording 12:34 · 210 MB` (recorded media
  time and bytes so far, plus `· part 2` once a part was saved) with a
  **Stop** button.
- Output is normal MP4 files with sound, saved through the browser's download
  flow like every other download.
- No length limit. The recording is saved in parts: every 30 minutes of media
  or 1 GB of pieces, whichever comes first, that stretch becomes
  `Title (part N).mp4` and its memory is freed.
- Recording ends, and the last part is saved, when:
  - the user presses Stop;
  - the playlist gains `#EXT-X-ENDLIST` (the stream ended);
  - the playlist stops responding or stops growing for 60 seconds.
- Other downloads keep working while a recording runs. ffmpeg is busy only for
  the few seconds each part takes to join.

## Non-goals (v1)

- **Live DASH.** Live DASH needs the manifest clock (`availabilityStartTime`,
  `$Number$` from wall time) to find the live edge. It stays locked, with the
  hint changed to "Live DASH streams aren't supported yet." It goes to
  `docs/BACKLOG.md`.
- **MP3 or audio-only rows on live cards.** Live cards list video qualities
  only. A live stream with no video quality (radio) stays locked with a hint.
- **Recording from the start of the stream's DVR window.** Only from the live
  edge.
- **Encrypted live streams.** Stay locked, as today.
- **Removing ads** that a site stitches into the stream. Whatever the playlist
  lists is recorded.
- **Surviving a browser restart or an offscreen crash mid-part.** Parts already
  saved stay saved. The part in progress is lost and the job ends as failed
  with "Recording stopped unexpectedly — parts already saved are kept".

## Anti-goals

- Anything that blocks other downloads for the length of a recording.
- One giant file that ends in an out-of-memory crash and loses everything.
- A recording that silently keeps running forever after the stream is gone.

## Constraints

- MV3 Chromium extension. The service worker sleeps. Long work runs in the
  offscreen document, which already exists for HLS/DASH (`offscreen/`).
- ffmpeg.wasm 0.12 runs one job at a time. Its in-memory file system (MEMFS)
  holds about 1.5 GB in practice (`MAX_CONVERT_BYTES` in `offscreen.js`).
- The vendored ffmpeg core includes `WORKERFS`, so a `Blob` can be mounted
  read-only into ffmpeg without copying it into the wasm heap.
- Pieces are fetched with `credentials: 'omit'`, as the HLS download does. The
  existing DNR Referer rules apply.
- Tests: `npm test` (node --test unit tests) and `npm run e2e` (Playwright
  against the local fixture at 127.0.0.1:8765). Both stay green.

## Approaches considered

1. **One file, length limit.** Pieces collect in MEMFS, joined into one MP4 on
   Stop. Simplest. Auto-stops at about 1.5 GB (about 40 minutes at 1080p).
   Holds ffmpeg the whole time, blocking other stream and MP3 jobs.
2. **MP4 in parts, no length limit.** Pieces are kept as `Blob`s, which Chrome
   moves to disk when they grow large. Every 30 minutes or 1 GB the stretch is
   joined into an MP4, saved, and freed. ffmpeg is busy only at part
   boundaries.
3. **Raw `.ts` straight to disk.** No ffmpeg. The File System Access API
   writes pieces into one file. Unlimited, but streams with separate audio
   can't be joined, the result is `.ts`, and a recorder tab must stay open.

**Picked: option 2** (user's choice, 2026-12-13). It is the only one that gives
normal MP4s with sound at any length without blocking other downloads, and it
reuses the tested stream-download pipeline.

## Design

### Detection and the card (`background/sources.js`, `popup/`)

- `hlsInfo.live === true` no longer locks an HLS card or an extractor (`fmt`)
  card. The card gets `live: true` and its options as today (`hlsOptions` for a
  master, one AV option for a media playlist), with every option marked
  `live: true`. Audio-only, M4A and MP3 rows are left out for live cards.
- Encrypted live stays `encrypted-hls`. Live DASH stays locked with the new
  hint.
- The popup shows a `LIVE` badge where the duration normally goes, and the
  main button reads **● Record**.
- A live card has no duration (`duration: null`): the probe's number is only
  the playlist window. So junk filtering never hides it as "too short", and
  `mergeSameVideoHls` never folds two live streams together. Hiding and
  reveal work as on any other card.
- An extractor (`fmt`) card with a live HLS stream (YouTube live) becomes
  live-only: Record plus the HLS qualities. Its ordinary file formats are
  left out, because for a live stream they aren't complete files.
- "Download as…" is not offered on live cards.

### Playlist parsing (`offscreen/m3u8-parser.js`)

- Each media segment gets `seq`: `EXT-X-MEDIA-SEQUENCE` (default 0) plus its
  index among media segments. Init segments get no `seq`.
- Existing fields and callers are unchanged.

### The recorder (new `offscreen/live-recorder.js`, driven by `offscreen.js`)

One recording = one video track, plus one audio track when the quality has a
separate audio playlist (`hlsAudioUrl`). Each track:

- Re-fetches its media playlist every `targetDuration / 2` seconds, clamped to
  1–6 seconds.
- Keeps the highest `seq` it has taken. New segments are those with a higher
  `seq`. On the first fetch, it takes only the newest segments covering up to
  30 seconds.
- A playlist whose `seq` jumps past segments it never saw (the recorder fell
  behind the window) carries on from what is listed. It counts the missed
  pieces on the job (`missed`), and the card doesn't show the count in v1.
- Fetches new pieces with the existing `fetchBytes` (retry and backoff) and
  keeps each as a `Blob` in order. It keeps the init segment (`EXT-X-MAP`) and
  puts it first in every part.
- Tracks bytes and media seconds per part and in total.

**Part cut.** When the video track's current part reaches 30 minutes of media
or the tracks' pieces reach 1 GB together, the recorder cuts. The cut point is
a video segment boundary. The audio track cuts at the same media time. The
recorder then:

1. builds one `Blob` per track from that part's pieces (init first);
2. mounts them with `WORKERFS` and runs ffmpeg
   `-i v -i a -map 0:v:0 -map 1:a:0 -c copy` (one input when the audio is
   muxed in), with `aac_adtstoasc` when the audio is ADTS as `outputFor`
   already decides, and timestamps reset so each part starts at 0:00;
3. reads the MP4 back, unmounts, drops that part's `Blob`s, and sends the MP4
   to the service worker as a blob URL.

Pieces keep arriving into the next part while a cut runs.

**ffmpeg sharing.** A stream download (`runJob`) keeps its pieces in
ffmpeg's memory for its whole run, up to about 1.5 GB. A part cut must not
run beside it, or both run out of memory. `offscreen.js` therefore gets one
ffmpeg lock:

- A stream download or MP3 conversion holds the lock for its whole run.
- A part cut holds it from mount to read-back.
- Each waits for the other. A recording keeps fetching pieces while its cut
  waits; only the save of that part is delayed.
- A delayed cut still cuts at the 30-minute / 1 GB boundary. Pieces that
  arrived after the boundary go into the next part, so a part's output never
  passes about 1 GB.
- Cancelling a job that holds the lock is the only path that may call
  `terminateFFmpeg()`. With one holder at a time, it can't wipe another job's
  files.
- Recording cuts from several recordings take the lock one after another.

**Ending.** Stop, `#EXT-X-ENDLIST`, or 60 seconds with no successful refresh
and no new segment (per track; the video track decides) flush the current
part through the same cut and end the job. An empty last part (nothing
recorded since the last cut) is skipped. A recording that ends with nothing
recorded at all fails with "Nothing was recorded".

### Messages (offscreen ↔ service worker)

- `rec.start {requestId, videoUrl, audioUrl, title}` starts a recording. It
  replies at once, like `hls.download`. The `requestId` is listed by
  `hls.status`, so the existing lost-job check covers recordings.
- `rec.stop {requestId}` flushes and ends. `hls.cancel` keeps meaning "abort,
  save nothing more" and is used only by the lost-job and teardown paths.
- `rec.progress {requestId, seconds, bytes, part}` at most every 1 second.
- `rec.part {requestId, part, blobUrl, sizeBytes, last}` for each saved part.
- `hls.finished {requestId, ok, ...}` ends the job, as today.

### The queue (`background/downloads.js`, `background/service_worker.js`)

- New job kind `live`, chosen by `option.live`.
- A `live` job starts at once and never waits in the queue. It does not count
  toward `maxConcurrent`. It does not take the one-ffmpeg-job slot, so VOD
  stream jobs still start while it records. `usesOffscreen` includes it, so
  the offscreen document stays open while it runs.
- Job state `recording`, with `progress = {seconds, bytes, part}`.
- Any number of recordings may run, one per card. A card that is already
  recording shows its Stop button, so the same stream can't be recorded twice
  from it.
- On `rec.part` the service worker saves the blob with `chrome.downloads`,
  always with `saveAs: false` (no Save As dialog every 30 minutes, whatever
  the setting says).
  The filename is `Title.mp4` when the part is the only one (`part === 1` and
  `last`), else `Title (part N).mp4`. It revokes the blob URL once the
  download completes, as today. The job keeps a `parts` list
  `{n, downloadId, sizeBytes}`.
- A part whose save fails (disk full, or the user cancels it in the
  browser) doesn't stop the recording. It is noted on the job, the next part
  is saved as normal, and the history entry reads "N of M parts saved" with
  `ok: false`.
- Stop from the popup sends `rec.stop`. The job moves to `saving` until the
  last part's download completes, then `done`.
- History gets one entry per recording: total size, last part's
  `downloadId`. Retry is not offered for live history entries.
- The finish notification says "Recording saved (N parts)".

### Popup (`popup/card.js`, `popup/format.js`)

- Recording state: `● Recording 12:34 · 210 MB`, then ` · part 2` after the
  first cut, and a **Stop** button. The dot is red.
- Saving state: "Saving…" with no buttons.
- The progress text and fraction functions get a `recording` case. There is no
  progress bar fraction for a recording, so the bar is hidden or shown as
  indeterminate.

## Tests

- **Unit:**
  - parser `seq`;
  - recorder new-segment selection (first fetch 30 seconds, then by `seq`, the
    window jump, `ENDLIST`);
  - part-cut decision (30 minutes, 1 GB, audio follows video time);
  - `sources` unlocks live HLS and fmt, keeps live DASH and encrypted locked,
    and drops audio rows;
  - queue: `live` starts at once past `maxConcurrent` and past a busy ffmpeg
    slot, part filenames, Stop flow, history entry;
  - `format` recording text.
- **E2E:** the fixture serves a live playlist whose window advances with time,
  built from the existing test TS pieces, and ends with `ENDLIST` on demand.
  Cases:
  - Record, wait, Stop gives one `.mp4` with nonzero size;
  - the stream ending saves on its own;
  - a recording with a lowered part limit gives two part files;
  - a VOD download runs while recording.

## Calls I made (check these)

- Live DASH, MP3 and audio-only on live cards, and the DVR start are out of v1.
- Up to 30 seconds of already-listed pieces are included at start.
- A recording keeps going when the stream's tab is closed.
- Recordings don't wait in the queue and don't count toward the
  parallel-download limit.
- Stop always saves; there is no "discard recording" button.
- Any number of recordings, one per card.
- Parts never open a Save As dialog. A failed part save doesn't stop the
  recording.
- YouTube live cards show only the live qualities and Record.
- While a normal stream download or MP3 conversion runs, a part's save waits
  for it to finish. Recording itself never pauses.
- After 60 seconds without new pieces, the recording ends and saves.
- `Title.mp4` for a one-part recording, `Title (part N).mp4` otherwise.

## Left to the builder

- Exact ffmpeg flags for resetting timestamps per part, checked on the fixture
  output.
- How the e2e lowers the part limit (for example a constant the test build can
  override). It must not add a user-visible setting.
- Refresh timer details, logging, and the exact progress throttle.
- CSS for the `LIVE` badge and the red dot.
