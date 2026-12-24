#!/bin/bash
# Runs the suites on Linux: the unit tests, the store build, then the end-to-end
# tests in Chromium and in Firefox. Exits 1 if any of them fails, is
# skipped, or runs no case.
# Needs test/linux/setup-ubuntu.sh (once), `npm i` and the ffmpeg.wasm files in
# vendor/ffmpeg/. From the repository root:
#
#   bash test/linux/run.sh                          everything
#   E2E_ONLY=1,25 bash test/linux/run.sh            only those end-to-end cases
#   bash test/linux/run.sh /usr/bin/firefox-esr     other browsers (E2E_BROWSER values)
#
# The suites run on a copy on Linux's own disk. The repository may be a Windows
# folder (/mnt/c in WSL, a mount in Docker), which forgives a wrong capital in a
# file name and is slow. The copy holds the files as they are now, committed or
# not.
set -euo pipefail

SRC=$(cd "$(dirname "$0")/../.." && pwd)
BROWSERS=("$@")
[ $# -gt 0 ] || BROWSERS=(chromium firefox)
export E2E_REQUIRED=1
# Where setup-ubuntu.sh puts Chromium; else Playwright's usual folder. Set here
# because the suites get a HOME of their own.
[ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ] || PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
[ -d "$PLAYWRIGHT_BROWSERS_PATH" ] || PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH

NODE_MIN=$(sed -n 's/.*"node": ">=\([0-9.]*\)".*/\1/p' "$SRC/package.json")
NODE_NOW=$(node --version 2>/dev/null | tr -d v || true)
if [ -z "$NODE_NOW" ] || ! printf '%s\n%s\n' "$NODE_MIN" "$NODE_NOW" | sort -V -C; then
  echo "The tests need Node $NODE_MIN or newer, and this is ${NODE_NOW:-a system without Node}: run test/linux/setup-ubuntu.sh first" >&2
  exit 1
fi
if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep ' libx264 ' > /dev/null; then
  echo "ffmpeg is missing or has no libx264 encoder: run test/linux/setup-ubuntu.sh first" >&2
  exit 1
fi
for f in ffmpeg.js 814.ffmpeg.js ffmpeg-core.js ffmpeg-core.wasm; do
  [ -f "$SRC/vendor/ffmpeg/$f" ] || { echo "vendor/ffmpeg/$f is missing: see vendor/ffmpeg/README.md" >&2; exit 1; }
done

WORK=$(mktemp -d "${TMPDIR:-/tmp}/vdl-linux-XXXXXX")
PIDS=()
set -m # a process group per suite, so an interrupted run can stop its browsers
trap 'for p in "${PIDS[@]}"; do kill -- "-$p" 2>/dev/null || true; done; wait; rm -rf "$WORK"' EXIT

mkdir "$WORK/ext" "$WORK/fixture"
tar -C "$SRC" --exclude=./.git --exclude=./node_modules --exclude=./dist -cf - . | tar -C "$WORK/ext" --no-same-owner -xf -
if [ -d "$SRC/node_modules/playwright-core" ]; then
  mkdir "$WORK/ext/node_modules"
  cp -r "$SRC/node_modules/playwright-core" "$WORK/ext/node_modules/"
fi
cd "$WORK/ext"

echo "Node $(node --version) on $(. /etc/os-release; echo "$PRETTY_NAME")"
npm test
npm run build
echo 'Making the video fixture'
TMPDIR=$WORK/fixture node -e "require('./test/e2e/fixture.cjs').build()"

# The fixture server's port is fixed, so two suites can only run at once when
# each has a network of its own. Root can make one, and so can an ordinary user
# on many systems. Where it isn't allowed (Docker, for one) they take turns.
ISOLATE=()
for try in 'unshare -n' 'unshare -rn'; do
  if $try ip link set lo up 2>/dev/null; then ISOLATE=($try); break; fi
done

suite() { # browser, folder
  mkdir -p "$2/home"
  mkdir -m 700 "$2/runtime"
  cp -r "$WORK/fixture/." "$2/"
  TMPDIR=$2 HOME=$2/home XDG_RUNTIME_DIR=$2/runtime E2E_BROWSER=$1 ISOLATED=${ISOLATE[*]} \
    "${ISOLATE[@]}" sh -c '[ -z "$ISOLATED" ] || ip link set lo up; exec node test/e2e/run.cjs' 2>&1 < /dev/null \
    | sed -u "s|^|${1##*/}: |"
}

FAILED=()
finish() { wait "${PIDS[$1]}" || FAILED+=("${BROWSERS[$1]}"); }
for i in "${!BROWSERS[@]}"; do
  suite "${BROWSERS[$i]}" "$WORK/run$i" &
  PIDS+=($!)
  [ ${#ISOLATE[@]} -gt 0 ] || finish "$i"
done
if [ ${#ISOLATE[@]} -gt 0 ]; then for i in "${!BROWSERS[@]}"; do finish "$i"; done; fi

if [ ${#FAILED[@]} -gt 0 ]; then echo "Linux run FAILED in: ${FAILED[*]}"; exit 1; fi
echo "Linux run passed: unit tests, build, end-to-end in ${BROWSERS[*]}${E2E_ONLY:+ (only cases $E2E_ONLY)}"
