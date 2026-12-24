# Backlog small fixes — design (short)
Status: implemented (merged to master).

Date: 2026-12-13 · Size: small change · Items 3 + 4 of `docs/BACKLOG.md`

## Why
The user tested on real sites: on some sites a stream card lists only the quality the
player loaded (other qualities appear only after switching in the site's player), and
YouTube pages show extra FILE cards (`VID —`) that copy the page's title and thumbnail.
Both make the card list wrong; the user wants the list to show what's really there.

## 1. Repeated YouTube FILE cards

**Cause (confirmed from a URL the user pasted):** the cards are short `googlevideo.com/
videoplayback` clips (`itag=18`, `dur=30.534` while the video is 20:55): ads / hover
previews played through a plain `<video src>`. The network sniffer already skips these
URLs (`isExtractorOwned`), but captures from the page scan (`content.js` → `addCapture`
message) don't go through that check, so each clip becomes a FILE card labelled with the
page's title and `og:image`.

**Fix (one sensible way):** drop non-extractor captures of extractor-owned URLs at intake
in the service worker (`addCapture` message → `captureFromMessage`), so DOM / page-hook
reports of `googlevideo.com/videoplayback` are ignored like network ones. Extractor
captures (`extractor: true`) are untouched — the FMT card keeps the real video.

## 2. All qualities of a stream (approach C — user's choice)

### Approaches considered
- **A. Per-site reader** of the site's player data (like `youtube.js` / `vimeo.js`).
  Exact for one site, nothing elsewhere.
- **B. Guess sibling URLs** from the one seen (`1080P_…` → `720P_…`). Rejected: quality
  URLs carry their own signed tokens, so guesses are likely refused.
- **C. Scan page scripts for `.m3u8` URLs as hints (chosen).** Generic: works on any
  site whose page lists its qualities' playlists. A hint only adds qualities to a card
  that already exists (same length); it never makes a card of its own, so ads and
  previews named in scripts add no clutter. A per-site reader can still be added later
  for a site C misses.

### Design
- **Find (content script).** A scanner reads inline `<script>` text and pulls out
  `http(s)` URLs ending in `.m3u8` (optionally followed by a query), handling JSON
  escaping (`https:\/\/…`, `&`) and HTML `&amp;`. Runs with the existing DOM scan
  (on load and on Force detection / `vdl.rescan`). At most 20 distinct URLs per page.
  Each is sent as an `addCapture` with `kind: 'hls'`, `source: 'script'`, `hint: true`.
- **Probe (service worker).** Hints go through the normal path: Referer rule, then
  `probe()`. A hint that is also captured for real (network / DOM) is no longer a hint:
  `hint` is true only while every report of that URL was a hint (fix `mergeCapture`,
  which otherwise keeps the first non-null value).
- **Merge (`sources.js`).** In `mergeSameVideoHls`, only non-hint cards can be the
  card others fold into; a probed hint whose length matches one (±1 s, as today) folds
  its qualities into it. A hint that matches nothing — or is unprobed, failed, live or
  encrypted — is dropped silently: no card, not counted in "N hidden".
- Hints that are media playlists of a master already on the card fold in as today.

### Non-goals
- No per-site reader in this change.
- No new card types or UI changes: extra qualities just appear in the existing list.

### Left to the builder
- Exact regex and where the scanner lives so it can be unit-tested (content scripts are
  classic scripts, not modules).
- Probe pacing for up to 20 hints (they go through the same `probe()` as other streams).

## Tests
- Unit: the scanner (escaped JSON, `&amp;`, duplicates, cap of 20, non-m3u8 ignored);
  `mergeCapture` hint rule; `buildSources` hint folds into a matching card, hint alone →
  no card and not hidden-counted, hint never becomes the card others fold into; intake
  drops a DOM `googlevideo.com/videoplayback` capture and keeps an extractor one.
- e2e: a fixture page whose inline script names the 360p and 720p playlists of a stream
  while the page only loads the 720p one → one card listing both; a script-named stream
  of a different length → no extra card.
