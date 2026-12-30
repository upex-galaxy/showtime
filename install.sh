#!/bin/sh
set -eu
[ "$#" -eq 2 ] || { echo 'Usage: sh install.sh FILE TRUSTED_SHA256' >&2; exit 2; }
bin="${PREFIX:-$HOME/.local}/bin"
mkdir -p "$bin"
stage=$(mktemp "$bin/.showtime.XXXXXX")
trap 'rm -f "$stage"' EXIT
cat < "$1" > "$stage"
if command -v sha256sum >/dev/null; then digest=$(sha256sum < "$stage"); else digest=$(shasum -a 256 < "$stage"); fi
[ "${digest%% *}" = "$2" ] || { echo 'Checksum mismatch' >&2; exit 1; }
chmod 755 "$stage"
"$stage" doctor --json | grep -E '"protocol":1[,}]' >/dev/null
if [ -f "$bin/showtime" ]; then cp "$bin/showtime" "$bin/showtime.previous"; fi
mv -f "$stage" "$bin/showtime"
echo "Installed $bin/showtime"
