# Backlog — saved for later

Ideas and known issues parked on 2026-12-12. Nothing here is being worked on yet;
each needs its own design before it is built.

## Planned features

### Live stream follow-ups
Live HLS recording shipped on 2026-12-13 (`docs/superpowers/specs/2026-12-13-live-recording-design.md`):
Record / Stop, MP4 parts every 30 min or 1 GB. Left out of that first version:
- **Live DASH** (`type="dynamic"`): needs the manifest clock (`availabilityStartTime`,
  `$Number$` from wall time) to find the live edge. Locked today.
- **Audio-only live streams** (radio) and MP3 recording of a live stream. Locked today.
- **Record from the start of the DVR window** instead of the live edge.

## Known issues

None open.

- Fixed on 2026-12-13 (branch `dash-fixes`), found testing DASH on the dash.js
  reference player: DASH pieces named like files (`.m4v`) showed as many FILE cards;
  DASH cards had no video-frame thumbnail; the progress text read "301 MB of 320 B".
- Fixed on 2026-12-13: only the playing HLS quality listed; extra YouTube FILE cards —
  see `docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`.
