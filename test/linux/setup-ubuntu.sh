#!/bin/bash
# Installs what the test suites need on Ubuntu 24.04: a desktop, a server, WSL
# or a container. The Dockerfile in this folder runs this same script, so every
# Linux run has the same tools. From the repository root:
#
#   sudo bash test/linux/setup-ubuntu.sh            installs; safe to run again
#   bash test/linux/setup-ubuntu.sh --dry-run       only prints what it would do
#
# What it installs:
#   - ffmpeg, wget and iproute2 from Ubuntu
#   - Firefox from Mozilla's apt repository, because Ubuntu's own firefox
#     package starts a Snap, which can't see /tmp (an installed Snap stays)
#   - Node 24 from nodejs.org in /usr/local, unless the Node on the PATH is new
#     enough for package.json (Ubuntu 24.04 has 18, which is not)
#   - Playwright's Chromium with its system libraries, in /ms-playwright
set -euo pipefail

cd "$(dirname "$0")/../.."
DRY=
[ "${1:-}" = --dry-run ] && DRY=1
run() { echo "+ $*"; [ -n "$DRY" ] || "$@"; }
write() { echo "+ write $1"; [ -n "$DRY" ] || printf "$2" > "$1"; }

. /etc/os-release
if [ "$ID $VERSION_ID" != "ubuntu 24.04" ]; then
  echo "This script is for Ubuntu 24.04, and this is ${PRETTY_NAME:-another system}." >&2
  exit 1
fi
if [ -z "$DRY" ] && [ "$(id -u)" != 0 ]; then
  echo "Run it as root: sudo bash test/linux/setup-ubuntu.sh" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
run apt-get update
run apt-get install -y --no-install-recommends ca-certificates wget iproute2 ffmpeg

KEY=/etc/apt/keyrings/packages.mozilla.org.asc
run install -d -m 0755 /etc/apt/keyrings
run wget -qO "$KEY" https://packages.mozilla.org/apt/repo-signing-key.gpg
write /etc/apt/sources.list.d/mozilla.list "deb [signed-by=$KEY] https://packages.mozilla.org/apt mozilla main\n"
write /etc/apt/preferences.d/mozilla 'Package: *\nPin: origin packages.mozilla.org\nPin-Priority: 1000\n'
run apt-get update
# Ubuntu's Snap stub has the higher version number, so this can be a downgrade.
run apt-get install -y --no-install-recommends --allow-downgrades firefox

NODE_MIN=$(sed -n 's/.*"node": ">=\([0-9.]*\)".*/\1/p' package.json)
NODE_NOW=$(node --version 2>/dev/null | tr -d v || true)
install_node() {
  local arch url dir file
  case $(dpkg --print-architecture) in
    amd64) arch=x64 ;;
    arm64) arch=arm64 ;;
    *) echo "nodejs.org has no Node for this processor: install Node $NODE_MIN or newer yourself." >&2; exit 1 ;;
  esac
  url=https://nodejs.org/dist/latest-v24.x
  dir=$(mktemp -d)
  wget -qO "$dir/SHASUMS256.txt" "$url/SHASUMS256.txt"
  file=$(grep -o "node-v[0-9.]*-linux-$arch\.tar\.gz" "$dir/SHASUMS256.txt")
  wget -qO "$dir/$file" "$url/$file"
  (cd "$dir" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  tar -xzf "$dir/$file" -C /usr/local --strip-components=1 --no-same-owner
  rm -rf "$dir"
  hash -r
}
if [ -n "$NODE_NOW" ] && printf '%s\n%s\n' "$NODE_MIN" "$NODE_NOW" | sort -V -C; then
  echo "Node $NODE_NOW is already here."
else
  echo "Node ${NODE_NOW:-(none)} is not $NODE_MIN or newer: installing Node 24 from nodejs.org in /usr/local."
  run install_node
fi

export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-/ms-playwright}
if [ -f node_modules/playwright-core/cli.js ]; then
  PLAYWRIGHT=(node node_modules/playwright-core/cli.js)
else # before `npm i`, or in the Dockerfile
  PLAYWRIGHT=(npx --yes "playwright-core@$(sed -n 's/.*"playwright-core": "[^0-9]*\([0-9.]*\)".*/\1/p' package.json)")
fi
run "${PLAYWRIGHT[@]}" install --with-deps chromium
run chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"

[ -n "$DRY" ] && exit 0
echo "Ready: Node $(node --version), $(firefox --version), $(ffmpeg -version | head -1 | cut -d' ' -f1-3), Chromium in $PLAYWRIGHT_BROWSERS_PATH"
