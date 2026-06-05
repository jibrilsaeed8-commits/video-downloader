# Video Downloader

A Chromium MV3 extension that detects and downloads videos from any site.

## Install

See `PLAN.md` for full architecture and task breakdown. Full install instructions coming in Task 7.

Load unpacked in Chrome: enable Developer Mode in `chrome://extensions`, then "Load unpacked" → select this directory.

## Scope

- Direct progressive video files (`.mp4`, `.webm`, `.mov`) on any site
- HLS streams (`.m3u8`) with segment download and ffmpeg.wasm mux
- DASH detection (`.mpd`)
- Vimeo public videos and YouTube uncipered streams
