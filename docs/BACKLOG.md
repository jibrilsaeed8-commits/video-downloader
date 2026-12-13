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

Found on 2026-12-13 testing DASH on the dash.js reference player
(`https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd`). The DASH download
itself worked (310 MB MP4 saved).

### DASH segments show up as many FILE cards
- Seen: one DASH card plus dozens of identical "FILE" cards with the page title; the
  count kept growing while the video played (26, then 51).
- Likely cause: this stream's segments end in `.m4v` (e.g. `..._1.m4v`).
  `PROGRESSIVE_EXT` in `background/media-utils.js` treats `.m4v` as a whole video file,
  and `SEGMENT_EXT` does not list it, so every segment request becomes a FILE card.
- Idea: ignore files that are segments of a known DASH (or HLS) stream — by host and
  path shared with the manifest's segment URLs, or by numbered-name patterns — rather
  than dropping `.m4v` everywhere.

### No video-frame thumbnail on DASH (and those FILE) cards
- Seen: grey play-icon placeholder on the DASH card and the FILE cards; the 10:35
  length shows, so the card itself is fine.
- To check: how the frame thumbnail is grabbed today and why it does not match a
  player that uses MediaSource (`blob:` video src).

### Wrong total size while a DASH download runs
- Seen: "301 MB of 320 B" — the done count is right, the total is not.
- To check: where the total comes from for `dash` jobs (looks like a tiny response,
  e.g. a `Range: bytes=0-0` check or the manifest, is being counted as the total).

The two issues parked on 2026-12-12 (only the playing HLS quality listed; extra
YouTube FILE cards) were fixed on 2026-12-13 — see
`docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`.
