# Live Stream Recording Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record live HLS streams in the background into `Title (part N).mp4` files, cut every 30 minutes or 1 GB, with Record/Stop on the card.

**Architecture:** A pure `offscreen/live-track.js` decides which playlist pieces are new and when a part is full. `offscreen/live-recorder.js` polls the playlists, keeps pieces as Blobs, and joins each part with ffmpeg (WORKERFS mount) under one ffmpeg lock shared with stream downloads. The queue gets a `live` job kind that starts at once, saves each part as it arrives, and ends on Stop / stream end / 60 s silence.

**Tech Stack:** MV3 extension, ES modules, ffmpeg.wasm 0.12 (vendored), node:test, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-13-live-recording-design.md`

## Global Constraints

- Part limits: `PART_SECONDS = 1800`, `PART_BYTES = 1024 ** 3`.
- Start window: up to the last `30` seconds of listed pieces.
- Refresh every `targetDuration / 2` seconds, clamped to 1–6 s.
- End after `60` seconds with no successful refresh and no new video piece.
- Progress messages at most every 1 s.
- Filenames: `Title.mp4` for a one-part recording, else `Title (part N).mp4`.
- Card copy: `● Record`, `● Recording 12:34 · 210 MB`, ` · part 2`, `Stop`, `Saving…`, badge `LIVE`.
- Errors: `Nothing was recorded`, `Recording stopped unexpectedly — parts already saved are kept`, history `N of M parts saved`.
- Notification: `Recording saved (N parts)`; one part: `Recording saved`.
- Live DASH lock hint: `Live DASH streams aren't supported yet.`
- Part saves never use Save As. No user-visible setting for part limits.
- Unit: `npm test`. E2E: `npm run e2e`. Both green at the end of every task that touches their area.

## Review Focus

1. Playlist refresh returns the same window twice (no new pieces): nothing is added twice — test in Task 1 (`takeNew` repeat).
2. Separate audio playlist runs ahead of / behind video: audio part cut follows video media time — test in Task 1 (`audioCutIndex`).
3. Recorder falls behind the window (seq jump): recording continues, `missed` counted — test in Task 1.
4. Service worker restarts mid-recording: job survives in session storage; lost-job check treats `recording` as busy — test in Task 3 (`reconcileHls` fails a missing recording with the spec message).
5. A stream download is queued while a recording runs: it starts (the recording takes no ffmpeg slot) — test in Task 3.

---

### Task 1: Parser `seq` + live track logic

**Files:**
- Modify: `offscreen/m3u8-parser.js` (media segment loop)
- Create: `offscreen/live-track.js`
- Test: `test/m3u8-parser.test.js`, create `test/live-track.test.js`

**Interfaces:**
- Produces: segment field `seq: number` (media segments only; `EXT-X-MEDIA-SEQUENCE` default 0, plus index among media segments).
- Produces (`live-track.js`):
  - `PART_SECONDS`, `PART_BYTES`, `START_WINDOW_SECONDS = 30`.
  - `takeNew(state: {lastSeq: number|null}, segments: Segment[], startWindow = START_WINDOW_SECONDS) -> {fresh: Segment[], init: Segment|null, missed: number}` — mutates `state.lastSeq`. `init` = last init segment before the first fresh piece (or null).
  - `partFull(part: {seconds, bytes}, limits = {seconds: PART_SECONDS, bytes: PART_BYTES}) -> boolean`.
  - `audioCutIndex(audioDurations: number[], videoSeconds: number) -> number` — largest count of audio pieces whose running total is ≤ `videoSeconds` (0 when the first piece is longer).
  - `refreshDelayMs(targetDuration: number) -> number` — clamp(target/2, 1, 6) × 1000.

- [ ] **Step 1: Failing tests.** Parser: `#EXT-X-MEDIA-SEQUENCE:100` + 3 segments → seqs `[100,101,102]`; none → `[0,1,2]`; init has no `seq`. live-track: first call with ten 4 s pieces takes the last 7 (≤ 30 s, 28 s); second call with the same list → `fresh: []`; list advanced by 2 → the 2 new; list jumped (lastSeq 9, list starts at 15) → `missed: 5`; one 40 s piece on first call → takes it (at least one); `partFull({seconds:1800,bytes:0})` true, `({seconds:10,bytes:1024**3})` true, `({seconds:10,bytes:10})` false; `audioCutIndex([2,2,2,2], 4)` → 2, `([2,2,2,2], 5)` → 2, `([2,2], 99)` → 2; `refreshDelayMs(2)` 1000, `(4)` 2000, `(20)` 6000.
- [ ] **Step 2: Run** `node --test test/m3u8-parser.test.js test/live-track.test.js` — Expected: FAIL (missing module / seq undefined).
- [ ] **Step 3: Implement** parser `seq` and `live-track.js`.
- [ ] **Step 4: Run** same — Expected: PASS; then `npm test` all pass.
- [ ] **Step 5: Commit** `feat: live playlist tracking (segment seq, new-piece selection, part limits)`.

### Task 2: Sources — live cards

**Files:**
- Modify: `background/sources.js` (`LOCK_HINTS`, `buildSources` hls/fmt/dash branches, `finish`)
- Test: `test/sources.test.js`

**Interfaces:**
- Produces: source field `live: boolean` (always present, false for non-live). Live sources: `duration: null`, every option `live: true`, no `group: 'audio'` rows and no MP3 rows, no `mergeSameVideoHls` folding. New lock reason `live-dash` with the spec hint; reason `live` removed.
- A `fmt` source with any live HLS capture: `live: true`, options = that HLS's video/av options only (progressive formats dropped).
- A live HLS whose options are all audio → locked `live-audio` hint `Live audio-only streams aren't supported yet.`

- [ ] **Step 1: Failing tests:** live media playlist card unlocked, `live: true`, one option `live: true`, `duration === null` even when probe said 12; live master → video/av options only, no MP3/M4A; two live streams with the same window length stay two cards; live card with 10 s window not junk-hidden; fmt card with live HLS + progressive → only HLS options, `live: true`; live DASH → `locked.reason === 'live-dash'`; encrypted live → `encrypted-hls`; existing test expecting `live` lock updated.
- [ ] **Step 2: Run** `node --test test/sources.test.js` — Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** In `finish`, skip `mp3Options` and filter `group === 'audio'` when `source.live`. `mergeSameVideoHls` ignores live via `duration === null`. Mark live after `base()` so a capture duration can't override null.
- [ ] **Step 4: Run** — PASS; `npm test` all pass.
- [ ] **Step 5: Commit** `feat: live HLS cards unlock with Record qualities`.

### Task 3: Queue — `live` jobs

**Files:**
- Modify: `background/downloads.js`
- Test: `test/downloads.test.js`

**Interfaces:**
- Consumes: `option.live` (Task 2).
- Produces:
  - `kindOf` → `'live'` when `option.live`. `deps.offscreen.record(job)` starts it; `deps.offscreen.stop(jobId)` asks it to finish.
  - `export function partFilename(filename: string, n: number, only: boolean) -> string`.
  - Queue methods: `stop(jobId)`, `handleRecProgress({requestId, seconds, bytes, part})`, `handleRecPart({requestId, part, blobUrl, sizeBytes, last})`.
  - Job states: `recording` (busy, offscreen) → `saving` (stop/end received, parts still downloading) → `done|failed`. `job.parts: [{n, downloadId, sizeBytes, state: 'saving'|'saved'|'failed'}]`, `job.progress = {seconds, bytes, part}`.
  - `hls.finished` for a live job: `ok` → done once every part is settled (else wait in `saving`); `!ok` with saved parts and not cancelled → failed with msg; `error: 'Nothing was recorded'` passes through.
  - `reconcileHls` fails a missing `recording` job with `Recording stopped unexpectedly — parts already saved are kept`.
  - Live jobs: start in `enqueue` regardless of slots; never counted in `pickNext`'s slot count; never block ffmpeg jobs.
  - History: one entry, `live: true`, `sizeBytes` = sum of parts, `downloadId` = last part's, `ok` = no failed part, `error` = `N of M parts saved` when some failed.
  - Notify: `Recording saved` / `Recording saved (N parts)`.

- [ ] **Step 1: Failing tests:** `partFilename('a/T.mp4', 2, false)` → `a/T (part 2).mp4`, `(…,1,true)` → `a/T.mp4`; live enqueued with maxConcurrent 1 and a running direct job → `recording`, `offRecord` called; hls job queued while live records → `running`; `handleRecPart` part 1 not last → `chrome.downloads.download` with `T (part 1).mp4`, `saveAs: false` even when job.saveAs; part download complete → blob revoked; `stop()` → `offStop` called; finished ok + last part complete → done, history `live: true` with summed size, notify `Recording saved (2 parts)`; a failed part → history `ok: false`, `1 of 2 parts saved`; `reconcileHls([])` after grace → failed with the spec message; progress updates `job.progress`.
- [ ] **Step 2: Run** `node --test test/downloads.test.js` — Expected: FAIL on new tests.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm test` all pass.
- [ ] **Step 5: Commit** `feat: live recording jobs in the queue (parts, stop, history)`.

### Task 4: Offscreen recorder, ffmpeg lock, service-worker wiring

**Files:**
- Create: `offscreen/ffmpeg-lock.js`, `offscreen/live-recorder.js`
- Modify: `offscreen/offscreen.js`, `background/service_worker.js`, `popup/main.js` (`stop` action)
- Test: create `test/ffmpeg-lock.test.js`, `test/live-recorder.test.js`

**Interfaces:**
- `ffmpeg-lock.js`: `withFfmpeg(fn: () => Promise<T>) -> Promise<T>` — runs one holder at a time, FIFO; a throwing holder releases.
- `live-recorder.js`: `createRecorder({videoUrl, audioUrl, limits, fetchPlaylist, fetchPiece, joinPart, onProgress, onPart, now, sleep, signal}) -> {stop(): void, done: Promise<{parts: number, bytes: number}>}`. All I/O injected so node tests drive it with fake playlists. `joinPart({video: Blob, audio: Blob|null, n}) -> Promise<Blob>` is ffmpeg in production. Rejects `Nothing was recorded` when nothing recorded; resolves after flushing on stop, `ENDLIST`, or 60 s idle.
- `offscreen.js`: `rec.start {requestId, videoUrl, audioUrl, title, limits?}` (replies `{ok, started}`, id listed by `hls.status`), `rec.stop {requestId}`; sends `rec.progress`, `rec.part`, `hls.finished`. `runJob` and MP3 conversion hold `withFfmpeg` for their whole run. `joinPart` mounts the track Blobs with WORKERFS (`createDir`, `mount('WORKERFS', {blobs}, dir)`, exec `-i dir/v [-i dir/a -map 0:v:0 -map 1:a:0] -c copy [-bsf:a aac_adtstoasc] -movflags +faststart out.mp4`, `unmount`, `deleteDir`), falling back to `writeFile` if mount throws.
- `service_worker.js`: `offscreen.record(job)` / `offscreen.stop(jobId)`; routes `rec.progress`/`rec.part` from the offscreen page only; popup handler `stop`. Part limits come from `chrome.storage.local` key `debugLivePartLimits` when present (e2e only), else defaults.

- [ ] **Step 1: Failing tests:** lock — second holder starts after first resolves; a rejecting holder doesn't block the next. Recorder (fake playlists, fake clock): records new pieces across refreshes without duplicates; with limits `{seconds: 8, bytes: 1e9}` and 4 s pieces cuts part 1 after 2 pieces and calls `onPart` with `n: 1, last: false`; `ENDLIST` flushes last part with `last: true`; stop flushes; 60 s of failed refreshes ends with what it has; nothing recorded → rejects `Nothing was recorded`; audio track cut at video time.
- [ ] **Step 2: Run** `node --test test/ffmpeg-lock.test.js test/live-recorder.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** lock, recorder, offscreen + SW wiring, popup `stop` action.
- [ ] **Step 4: Run** — PASS; `npm test` all pass.
- [ ] **Step 5: Commit** `feat: offscreen live recorder with part joins under one ffmpeg lock`.

### Task 5: Popup Record / Stop

**Files:**
- Modify: `popup/format.js`, `popup/card.js`, `popup/strip.js`, `popup/history.js`, `popup/popup.css`
- Test: `test/popup-format.test.js`

**Interfaces:**
- `progressText(job)` for `state: 'recording'` → `● Recording 12:34 · 210 MB` (+ ` · part 2` when `progress.part > 1`); `progressFraction` → null.
- Card: `source.live` → thumbnail badge `LIVE` (instead of duration), main button `● Record`, menu without "Download as…" and "Download as MP3". A live job in `recording` shows `Stop` (calls `actions.stop`) instead of Cancel; strip the same. History rows with `live: true` have no Retry.

- [ ] **Step 1: Failing tests:** `progressText({state:'recording', progress:{seconds:754, bytes:210*1024*1024, part:1}})` → `● Recording 12:34 · 210 MB`; part 2 → `… · part 2`; zero bytes → `● Recording 0:00`; fraction null.
- [ ] **Step 2: Run** `node --test test/popup-format.test.js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm test` all pass.
- [ ] **Step 5: Commit** `feat: Record and Stop on live cards`.

### Task 6: E2E live fixture and cases, docs

**Files:**
- Modify: `test/e2e/fixture.cjs`, `test/e2e/run.cjs`, `README.md`, `docs/BACKLOG.md`

- [ ] **Step 1:** Fixture route `/live/index.m3u8?id=<n>` serving a sliding 3-piece window over the existing test TS pieces (advances one piece per 2 s of wall time since first request for that id, `TARGETDURATION` 2), `/live/end?id=<n>` adds `ENDLIST`; page `live.html` playing it. Bump fixture temp dir version.
- [ ] **Step 2:** Cases: (a) live card shows `LIVE` and `● Record`, Record → card shows `● Recording`, wait ~6 s, Stop → one `.mp4` > 0 bytes named without "(part"; (b) end route → saves on its own; (c) `debugLivePartLimits {seconds: 4}` → two or more `(part N).mp4` files; (d) a VOD HLS download finishes while a recording runs.
- [ ] **Step 3: Run** `npm run e2e` — new cases fail before wiring is complete is not observable here (built after Task 5); Expected: all pass. Fix code (not tests) on failure via systematic-debugging.
- [ ] **Step 4:** README live section; BACKLOG: live recording done, live DASH / audio-only live / DVR start added as planned.
- [ ] **Step 5: Commit** `test: live recording e2e; docs`.
