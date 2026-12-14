#!/bin/sh
# Runs inside the Linux container (see run-docker.cjs): the unit suite, then
# the end-to-end suite in Chromium and in Firefox. Stops at the first failure.
set -e
node --version
ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libx264
firefox --version
npm test
npm run e2e
E2E_BROWSER=firefox npm run e2e
