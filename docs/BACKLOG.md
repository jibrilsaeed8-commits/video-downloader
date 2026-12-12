# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

### MPEG-DASH (`.mpd`) support
- Today: DASH manifests are detected and shown as a card with a disabled **⤓ Get**
  ("DASH not supported yet").
- Idea: parse the MPD (video + audio adaptation sets), list qualities like HLS, fetch
  segments in the offscreen document and mux with ffmpeg.wasm — the same pipeline HLS uses.
- Note: the request was written as "MPEG.FLASH"; read here as MPEG-DASH. If it meant
  Flash video (`.flv`), say so and this entry changes.

### Livestream downloads
- Today: live HLS (no `#EXT-X-ENDLIST`) is a locked card ("Live streams aren't supported yet").
- Idea: record from "now" — keep re-fetching the media playlist, download new segments
  as they appear, stop when the user presses Stop or the stream ends, then mux.
- Open questions: memory limit of ffmpeg.wasm for long recordings (write to disk in
  parts?), what to show while recording, what happens if the popup closes.

## Known issues (left as is for now)

### Duplicate FILE cards on YouTube
- Seen on a YouTube watch page: one FMT card, one HLS card, then several **FILE** cards
  with the same title, each showing `VID —` (no quality, no size).
- Likely cause (not yet checked): the network sniffer catches several `googlevideo.com`
  `videoplayback` requests (different itag / range / session params) whose URLs don't
  dedup to one key, so each becomes its own card. Probably they should fold into the
  FMT card, or be dropped when an extractor card exists for the page.
