# Fix Plan — from REVIEW.md (2026-12-12)

Rule: execute in order. Each step names its REVIEW.md IDs and its done-check. No scope creep. Items not listed here stay open in REVIEW.md.

| # | Step | IDs | Done when |
|---|------|-----|-----------|
| 1 | ffmpeg worker loading | C1 | loader passes `classWorkerURL` for `814.ffmpeg.js`; vendor README lists it; file present (download needs user OK) |
| 2 | Detection fixes | H1, H3, H4, H5 | SW reclassifies DOM entries; Vimeo `all_frames`; hooks run as manifest `world: MAIN` scripts (no inline `<script>`); range/fragment URLs deduped, googlevideo skipped |
| 3 | YouTube SPA | H2 | captures cleared on `onHistoryStateUpdated`; player response read fresh from MAIN world; adaptive formats labelled video-only / audio-only |
| 4 | HLS robustness | H6, M1, M2 | per-segment retry w/ backoff; sibling workers abort on fatal error; cancel works during mux; blob URL revoked after download completes |
| 5 | Separate audio | C2 | parser attaches `EXT-X-MEDIA` audio URI to variants; downloader fetches both; ffmpeg maps v+a |
| 6 | Memory + SW lifetime | C3, H7 | segments written to ffmpeg FS incrementally (no 4× copy); offscreen replies "started" then sends `hls.done`/`hls.error` as separate events |
| 7 | Filenames etc. | M3, M5, M6 | network captures get tab title; generic URL names (master/index/playlist/videoplayback) replaced by title; Windows-safe sanitize incl. folder; restore merges instead of overwriting |
| 8 | Tests | Low | `node --test` covers parseM3U8, classifyMedia, dedup key, sanitizeFilename, inferFilename |
| 9 | Verify | — | `node --check` on all JS, tests green, manifest valid JSON |

Deferred (not in this plan): M4 popup reconnect, M7 credentials/Referer, Low cleanup items except tests.

## Status (2026-12-12)

Steps 1–9 done: code changed, 24 unit tests pass, every JS file passes `node --check`, and all manifest file references exist.

Still open:
- ~~`vendor/ffmpeg/814.ffmpeg.js` missing~~: downloaded on 2026-12-12 from unpkg `@ffmpeg/ffmpeg@0.12.10` (2,648 bytes, gitignored).
- No in-browser test run yet. Load it unpacked and test: one progressive download, one HLS master with separate audio, cancel during mux, a YouTube SPA navigation, and a Vimeo embed.

Changes beyond the step list:
- `EXT-X-MAP` `BYTERANGE` support, and repeated identical init segments skipped (needed for step 5).
- The offscreen doc is kept open until the browser has saved the blob (otherwise a slow Save As dialog lost the file).
- While the popup is closed, only the latest progress message is buffered.
