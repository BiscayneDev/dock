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
  <key>CFBundleVersion</key><string>7</string>
  <key>CFBundleShortVersionString</key><string>1.2.3</string>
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
# Local builds do not load Sparkle. A release/compile-fixture build must
# provide a canonical EdDSA public key AND a verified official distribution.
# Verify and unpack the archive ourselves: never link arbitrary extracted files.
sparkle="${DOCK_SPARKLE_DISTRIBUTION:-}"
updateKey="${DOCK_UPDATE_PUBLIC_KEY:-}"
# Ignore any ambient input. Only the verified extraction below may supply
# the framework directory to the root DockDesktop manifest target.
unset DOCK_BUILD_VERIFIED_SPARKLE_DIR
if [[ -n "$sparkle" || -n "$updateKey" ]]; then
  [[ -n "$sparkle" && -n "$updateKey" ]] || { echo "Both DOCK_SPARKLE_DISTRIBUTION and DOCK_UPDATE_PUBLIC_KEY are required" >&2; exit 1; }
  node -e 'const k=process.argv[1]; const b=Buffer.from(k,"base64"); if(b.length!==32||b.toString("base64")!==k){ console.error("Invalid Sparkle public EdDSA key");process.exit(1) }' "$updateKey"
  archive="$tmp/Sparkle-2.11.2.tar.xz"
  cp "$sparkle/Sparkle-2.11.2.tar.xz" "$archive"
  expected=5bf1bedbee125ed4de7fa2499969976ba5bd8e2a5bd0c2e3a6ad8757178ac528
  [[ "$(shasum -a 256 "$archive" | cut -d ' ' -f 1)" == "$expected" ]] || { echo "Sparkle archive checksum mismatch" >&2; exit 1; }
  pinned="$tmp/sparkle"
  mkdir "$pinned"
  tar -xJf "$archive" -C "$pinned"
  test -d "$pinned/Sparkle.framework"
  mkdir "$contents/Frameworks"
  ditto "$pinned/Sparkle.framework" "$contents/Frameworks/Sparkle.framework"
  cp "$pinned/LICENSE" "$contents/Resources/Sparkle-LICENSE"
  plist="$contents/Info.plist"
  plutil -insert SUFeedURL -string 'https://dock-harness.vercel.app/updates/macos/appcast.xml' "$plist"
  plutil -insert SUPublicEDKey -string "$updateKey" "$plist"
  for key in SUVerifyUpdateBeforeExtraction SURequireSignedFeed SURequireFeedBundleIdentifier; do
    plutil -insert "$key" -bool YES "$plist"
  done
  for key in SUAllowsKeyRotationBeforeExtraction SUAllowsPackageUpdates SUEnableAutomaticChecks SUAutomaticallyUpdate SUAllowsAutomaticUpdates SUEnableSystemProfiling SUEnableJavaScript; do
    plutil -insert "$key" -bool NO "$plist"
  done
  plutil -insert SUSignedFeedFailureExpirationInterval -integer 0 "$plist"
fi
plutil -lint "$contents/Info.plist"
# Use a separate scratch directory for updater builds so an ordinary local
# build cannot accidentally reuse an executable linked to Sparkle.
if [[ -n "$sparkle" ]]; then
  # Package.swift applies the framework search path and bundle-relative
  # runpath only to DockDesktop, never the SwiftTerm code-generator tools.
  DOCK_BUILD_VERIFIED_SPARKLE_DIR="$pinned" \
    swift build --disable-automatic-resolution -c release -j 3 --scratch-path .build/signed-updater
  compiled=.build/signed-updater
else
  swift build --disable-automatic-resolution -c release -j 3
  compiled=.build
fi
cp "$compiled/release/DockDesktop" "$contents/MacOS/"
# Fail before signing/packaging if the actual binary does not match the
# requested mode. This also protects against an incorrectly cached manifest.
linked="$(otool -L "$contents/MacOS/DockDesktop")"
if [[ -n "$sparkle" ]]; then
  loadCommands="$(otool -l "$contents/MacOS/DockDesktop")"
  grep -F '@rpath/Sparkle.framework/Versions/B/Sparkle' <<<"$linked" >/dev/null &&
    grep -F '@executable_path/../Frameworks' <<<"$loadCommands" >/dev/null ||
    { echo "Configured Dock binary lacks its embedded Sparkle linkage/runpath" >&2; exit 1; }
else
  if grep -F 'Sparkle.framework' <<<"$linked"; then
    echo "Ordinary Dock binary unexpectedly links Sparkle" >&2
    exit 1
  fi
fi
cp "$compiled/checkouts/SwiftTerm/LICENSE" "$contents/Resources/SwiftTerm-LICENSE"
cp -R "$compiled/release/SwiftTerm_SwiftTerm.bundle" "$contents/Resources/"
chmod -R u+w "$contents/Resources"
xattr -cr "$bundle"
# Preserve Sparkle's upstream nested code signatures and entitlements during
# the ad-hoc fixture build. A separately authorized release lane signs every
# embedded component using the Developer ID identity before notarization.
# The native updater refuses to start with this ad-hoc outer signature.
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --strict --deep --verbose=2 "$bundle"

if [[ -e "$dest" ]]; then
  mv "$dest" "$tmp/previous.app"
fi
if ! mv "$bundle" "$dest"; then
  trap - EXIT
  if [[ -e "$tmp/previous.app" ]]; then mv "$tmp/previous.app" "$dest"; fi
  exit 1
fi
printf 'Built %s\n' "$dest"
