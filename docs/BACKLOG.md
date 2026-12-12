# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

### MPEG-DASH (`.mpd`) support
- Today: DASH manifests are detected and shown as a card with a disabled **⤓ Get**
  ("DASH not supported yet").
- Idea: parse the MPD (video + audio adaptation sets), list qualities like HLS, fetch
  segments in the offscreen document and mux with ffmpeg.wasm — the same pipeline HLS uses.

### Livestream downloads
- Today: live HLS (no `#EXT-X-ENDLIST`) is a locked card ("Live streams aren't supported yet").
- Idea: record from "now" — keep re-fetching the media playlist, download new segments
  as they appear, stop when the user presses Stop or the stream ends, then mux.
- Open questions: memory limit of ffmpeg.wasm for long recordings (write to disk in
  parts?), what to show while recording, what happens if the popup closes.

## Known issues (left as is for now)

### Only the playing quality is listed until the user switches quality (minor)
- Seen on an HLS card (PH icon): the list showed only `MP4 · 1920×1080 · 60fps` (plus
  MP3s) although the site's player offers 1080 / 720 / 480 / 240. After picking 720 in
  the site's player, `1280×720 · 60fps` appeared too.
- Likely cause (not yet checked): this site publishes one playlist per quality and the
  player only requests the one it plays; the extension merges same-length playlists
  into one card (`mergeSameVideoHls`) but can only list the ones it has seen.
- Possible fix: find the other qualities without the player loading them — e.g. the
  page's player config / a master playlist URL, or guessing sibling URLs from the
  pattern of the one seen (`…/1080P_…/index.m3u8` → `720P_…`), probing each.

### Duplicate FILE cards on YouTube
- Seen on a YouTube watch page: one FMT card, one HLS card, then several **FILE** cards
  with the same title, each showing `VID —` (no quality, no size).
- Likely cause (not yet checked): the network sniffer catches several `googlevideo.com`
  `videoplayback` requests (different itag / range / session params) whose URLs don't
  dedup to one key, so each becomes its own card. Probably they should fold into the
  FMT card, or be dropped when an extractor card exists for the page.
