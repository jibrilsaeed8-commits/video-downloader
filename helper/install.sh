#!/bin/sh
# Sets up the yt-dlp helper for this Linux user:  sh helper/install.sh <extension id shown on the card>
# Remove it with:                                  sh helper/install.sh --uninstall
# Snap and Flatpak browsers cannot start a helper from here.
set -eu
name=com.vdl.ytdlp
dir="${XDG_DATA_HOME:-$HOME/.local/share}/video-downloader-helper"
config="${XDG_CONFIG_HOME:-$HOME/.config}"
chromium="$config/google-chrome $config/chromium $config/BraveSoftware/Brave-Browser $config/microsoft-edge"
firefox="$HOME/.mozilla/native-messaging-hosts"

id="${1:-}"
if [ "$id" = --uninstall ]; then
  for d in $chromium; do rm -f "$d/NativeMessagingHosts/$name.json"; done
  rm -f "$firefox/$name.json"
  rm -rf "$dir"
  echo "Helper removed."
  exit 0
fi
case "$id" in
  *[!A-Za-z0-9@._{}-]* | '') echo "Usage: sh helper/install.sh <extension id>" >&2; exit 1 ;;
esac
node=$(command -v node) || { echo "Node.js was not found." >&2; exit 1; }
ytdlp=$(command -v yt-dlp) || { echo "yt-dlp was not found." >&2; exit 1; }
command -v ffmpeg >/dev/null || echo "Warning: ffmpeg was not found; yt-dlp needs it for 720p+ with sound." >&2

mkdir -p "$dir"
cp "$(dirname "$0")/vdl-helper.mjs" "$dir/"
"$node" -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ ytdlp: [process.argv[2]] }))' "$dir/config.json" "$ytdlp"
printf '#!/bin/sh\nexec "%s" "$(dirname "$0")/vdl-helper.mjs" "$@"\n' "$node" > "$dir/vdl-helper"
chmod 755 "$dir/vdl-helper"

manifest() { printf '{"name":"%s","description":"Video Downloader yt-dlp helper","type":"stdio","path":"%s",%s}\n' "$name" "$dir/vdl-helper" "$1"; }
case "$id" in
  *@*) mkdir -p "$firefox"; manifest "\"allowed_extensions\":[\"$id\"]" > "$firefox/$name.json" ;;
  *) for d in $chromium; do
       mkdir -p "$d/NativeMessagingHosts"
       manifest "\"allowed_origins\":[\"chrome-extension://$id/\"]" > "$d/NativeMessagingHosts/$name.json"
     done ;;
esac
echo "Helper installed in $dir. Click 'Try again' on the card."
