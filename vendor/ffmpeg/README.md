# ffmpeg.wasm Vendor Files

This directory holds the ffmpeg.wasm binaries required for HLS muxing. The
files are **not committed** to the repository (see `.gitignore`). You must
download them once before using the extension's HLS download feature.

## Required files

Place these four files in `vendor/ffmpeg/`:

| File | Source |
|---|---|
| `ffmpeg.js` | `@ffmpeg/ffmpeg@0.12.10` UMD wrapper |
| `ffmpeg-core.js` | `@ffmpeg/core@0.12.6` core script |
| `ffmpeg-core.wasm` | `@ffmpeg/core@0.12.6` WebAssembly binary |
| `ffmpeg-core.worker.js` | *(optional)* only exists in the multithreaded `@ffmpeg/core-mt` build; the single-threaded core used here has no worker file |

Total download size is approximately 30 MB. The loader probes for
`ffmpeg-core.worker.js` and works fine without it (single-threaded build).

## CDN URLs

```
https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js
https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js
https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm
https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.worker.js
```

## PowerShell download snippet

Run this from the repository root:

```powershell
$base = "vendor/ffmpeg"
New-Item -ItemType Directory -Force $base | Out-Null
$files = @{
  "ffmpeg.js"               = "https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js"
  "ffmpeg-core.js"          = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js"
  "ffmpeg-core.wasm"        = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm"
  "ffmpeg-core.worker.js"   = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.worker.js"
}
foreach ($name in $files.Keys) {
  Invoke-WebRequest -Uri $files[$name] -OutFile "$base/$name"
}
```

## Checksums

Verify file integrity via the upstream release notes:
- `@ffmpeg/core` releases: https://github.com/ffmpegwasm/ffmpeg.wasm/releases
- `@ffmpeg/ffmpeg` releases: https://github.com/ffmpegwasm/ffmpeg.wasm/releases

(verify via vendor changelog)

## Notes

- The UMD wrapper (`ffmpeg.js`) sets a `window.FFmpegWASM` global which the
  extension's `offscreen/ffmpeg-loader.js` reads.
- Cross-origin isolation is **not** required for UMD builds at version 0.12.x
  because they ship a single-threaded WASM build by default. The worker file is
  still needed for the loader call signature but is used as a URL reference only.
- If the HLS panel shows "ffmpeg.wasm not vendored", the files are missing or
  were placed in the wrong directory.
