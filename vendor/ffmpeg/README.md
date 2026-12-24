# ffmpeg.wasm Vendor Files

This directory holds the ffmpeg.wasm binaries required for HLS muxing. The
files are **not committed** to the repository (see `.gitignore`). You must
download them once before using the extension's HLS download feature.

## Required files

Place these files in `vendor/ffmpeg/`:

| File | Source |
|---|---|
| `ffmpeg.js` | `@ffmpeg/ffmpeg@0.12.10` UMD wrapper |
| `814.ffmpeg.js` | `@ffmpeg/ffmpeg@0.12.10` UMD worker chunk — **required**: `ffmpeg.js` spawns it as a Worker from the same folder; without it every mux fails |
| `ffmpeg-core.js` | `@ffmpeg/core@0.12.6` core script |
| `ffmpeg-core.wasm` | `@ffmpeg/core@0.12.6` WebAssembly binary |
| `ffmpeg-core.worker.js` | *(optional)* only exists in the multithreaded `@ffmpeg/core-mt` build; the single-threaded core used here has no worker file |

Total download size is approximately 30 MB. The loader probes for
`ffmpeg-core.worker.js` and works fine without it (single-threaded build).

## CDN URLs

```
https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js
https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js
https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js
https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm
```

## Download snippet

Run one of these from the repository root.

Linux and macOS (bash):

```bash
for f in ffmpeg@0.12.10/dist/umd/ffmpeg.js ffmpeg@0.12.10/dist/umd/814.ffmpeg.js \
         core@0.12.6/dist/umd/ffmpeg-core.js core@0.12.6/dist/umd/ffmpeg-core.wasm; do
  curl -fL -o "vendor/ffmpeg/${f##*/}" "https://unpkg.com/@ffmpeg/$f" || break
done
```

Windows (PowerShell):

```powershell
$base = "vendor/ffmpeg"
New-Item -ItemType Directory -Force $base | Out-Null
$files = @{
  "ffmpeg.js"               = "https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js"
  "814.ffmpeg.js"           = "https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js"
  "ffmpeg-core.js"          = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js"
  "ffmpeg-core.wasm"        = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm"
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
  because they ship a single-threaded WASM build by default.
- `ffmpeg.js` resolves `814.ffmpeg.js` relative to its own script URL, so it
  must sit next to `ffmpeg.js`. Don't pass `classWorkerURL`: that starts a
  module worker, and the UMD chunk needs `importScripts`.
- `manifest.json` must keep `'wasm-unsafe-eval'` in
  `content_security_policy.extension_pages`. MV3's default CSP is
  `script-src 'self'`, which blocks `WebAssembly.instantiate()`
  ("CompileError … violates the following Content Security policy directive").
- If the HLS panel shows "ffmpeg.wasm not vendored", the files are missing or
  were placed in the wrong directory.
