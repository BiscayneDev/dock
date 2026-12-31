#!/bin/bash
# Fetch the official, pinned Sparkle distribution; no installation or execution.
set -euo pipefail
version=2.11.2
digest=5bf1bedbee125ed4de7fa2499969976ba5bd8e2a5bd0c2e3a6ad8757178ac528
archive="Sparkle-$version.tar.xz"
dest="${1:?Usage: desktop/fetch-sparkle.sh /absolute/new-directory}"
[[ "$dest" = /* && ! -e "$dest" && ! -L "$dest" ]] || { echo "Choose an unused absolute directory" >&2; exit 1; }
mkdir "$dest"
trap 'rm -rf "$dest"' EXIT
curl -q --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
    --connect-timeout 15 --max-time 180 --retry 2 \
    "https://github.com/sparkle-project/Sparkle/releases/download/$version/$archive" -o "$dest/$archive"
actual="$(shasum -a 256 "$dest/$archive" | cut -d ' ' -f 1)"
[[ "$actual" == "$digest" ]] || { echo "Sparkle archive checksum mismatch" >&2; exit 1; }
tar -xJf "$dest/$archive" -C "$dest"
test -d "$dest/Sparkle.framework"
test -x "$dest/bin/sign_update"
trap - EXIT
printf '%s\n' "$dest"
