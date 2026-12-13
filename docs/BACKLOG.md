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

## Known issues

None open. The two parked on 2026-12-12 (only the playing HLS quality listed; extra
YouTube FILE cards) were fixed on 2026-12-13 — see
`docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`.
