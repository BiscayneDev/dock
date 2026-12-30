#!/bin/bash
# Run ./build.sh [path/to/Dock.app or destination directory] on Apple Silicon
# with the Xcode Command Line Tools. The default is ./outputs/Dock.app.
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
dest="${1:-outputs/Dock.app}"
case "$dest" in *.app) ;; *) dest="$dest/Dock.app" ;; esac
mkdir -p "$(dirname "$dest")"
dest="$(cd "$(dirname "$dest")" && pwd)/$(basename "$dest")"
if [[ -e "$dest" || -L "$dest" ]]; then
  if [[ -L "$dest" || ! -f "$dest/Contents/Info.plist" ||
        "$(plutil -extract CFBundleIdentifier raw "$dest/Contents/Info.plist")" != "so.shipyard.dock.desktop" ]]; then
    echo "Choose an unused output path. Cannot replace $dest." >&2
    exit 1
  fi
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/.dock-build.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
bundle="$tmp/Dock.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cd "$src"
cp -X index.html *.js *.css ../public/desktop/*.png *.woff sail.svg *LICENSE AppIcon.icns "$contents/Resources/"
node bundle.mjs "$contents/Resources/core.js"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>so.shipyard.dock.desktop</string>
  <key>CFBundleName</key><string>Dock</string>
  <key>CFBundleDisplayName</key><string>Dock</string>
  <key>CFBundleExecutable</key><string>DockDesktop</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>6</string>
  <key>CFBundleShortVersionString</key><string>1.2.2</string>
  <key>CFBundleIconFile</key><string>AppIcon.icns</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
# A copied source archive may not include Git metadata. Never label it clean.
revision=Unavailable
tree=unverified
if root="$(git -C "$src" rev-parse --show-toplevel 2>/dev/null)" &&
   [[ "$root" == "$(cd "$src/.." && pwd -P)" ]] &&
   candidate="$(git -C "$src" rev-parse --verify HEAD 2>/dev/null)" &&
   [[ "$candidate" =~ ^[0-9a-f]{40}$ ]]; then
  revision="$candidate"
  if state="$(git -C "$src" status --porcelain --untracked-files=normal 2>/dev/null)"; then
    if [[ -z "$state" ]]; then tree=clean; else tree=modified; fi
  fi
fi
plutil -insert DockSourceRevision -string "$revision" "$contents/Info.plist"
plutil -insert DockSourceTree -string "$tree" "$contents/Info.plist"
plutil -insert DockBuiltAt -string "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
swift build --disable-automatic-resolution -c release -j 3
cp .build/release/DockDesktop "$contents/MacOS/"
cp .build/checkouts/SwiftTerm/LICENSE "$contents/Resources/SwiftTerm-LICENSE"
cp -R .build/release/SwiftTerm_SwiftTerm.bundle "$contents/Resources/"
chmod -R u+w "$contents/Resources"
xattr -cr "$bundle"
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --strict --verbose=2 "$bundle"

if [[ -e "$dest" ]]; then
  mv "$dest" "$tmp/previous.app"
fi
if ! mv "$bundle" "$dest"; then
  trap - EXIT
  if [[ -e "$tmp/previous.app" ]]; then mv "$tmp/previous.app" "$dest"; fi
  exit 1
fi
printf 'Built %s\n' "$dest"
