# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

### Livestream downloads
- Today: live HLS (no `#EXT-X-ENDLIST`) and live DASH (`type="dynamic"`) are locked cards
  ("Live streams aren't supported yet").
- Idea: record from "now" — keep re-fetching the media playlist, download new segments
  as they appear, stop when the user presses Stop or the stream ends, then mux.
- Open questions: memory limit of ffmpeg.wasm for long recordings (write to disk in
  parts?), what to show while recording, what happens if the popup closes.

## Known issues

None open.

- Fixed on 2026-12-13 (branch `dash-fixes`), found testing DASH on the dash.js
  reference player: DASH pieces named like files (`.m4v`) showed as many FILE cards;
  DASH cards had no video-frame thumbnail; the progress text read "301 MB of 320 B".
- Fixed on 2026-12-13: only the playing HLS quality listed; extra YouTube FILE cards —
  see `docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`.
