#!/bin/bash
# Run ONLY on an authorized Apple-silicon release Mac. Creates local artifacts,
# never publishes, installs, modifies Keychain items, or handles raw secrets.
set -euo pipefail
umask 077

fail() { printf 'Dock release: %s\n' "$*" >&2; exit 1; }
[[ $# -ge 2 && $# -le 3 && "$1" == "--prepare" ]] ||
  fail "usage: bash desktop/release-macos.sh --prepare /absolute/unused/output-dir [--bootstrap]"
bootstrap=0
if [[ $# == 3 ]]; then
  [[ "$3" == "--bootstrap" ]] || fail "unknown option"
  bootstrap=1
fi
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] ||
  fail "Use an Apple silicon Mac with Xcode and the authorized signing identity."
[[ "$2" == /* && "$2" != */ ]] || fail "Provide an absolute unused output directory."
parent="$(cd "$(dirname "$2")" && pwd -P)" || fail "Output parent must exist."
out="$parent/$(basename "$2")"
[[ ! -e "$out" && ! -L "$out" ]] || fail "Output already exists."
src="$(cd "$(dirname "$0")" && pwd -P)"
repo="$(cd "$src/.." && pwd -P)"
case "$out/" in "$repo/"*) fail "Output must be outside the source checkout." ;; esac
cd "$repo"
[[ "$(git rev-parse --show-toplevel)" == "$repo" && -z "$(git status --porcelain --untracked-files=normal)" ]] ||
  fail "Release from an exact clean checkout."
revision="$(git rev-parse --verify HEAD)"
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || fail "Unverified source revision."

: "${DOCK_SIGNING_IDENTITY:?Set the approved Developer ID Application certificate name (not its private key).}"
: "${DOCK_NOTARY_PROFILE:?Set the existing authorized notarytool Keychain profile name.}"
: "${DOCK_RELEASE_TEAM_ID:?Set the expected nonsecret Apple Developer Team ID from the approved release record.}"
[[ "$DOCK_RELEASE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || fail "Invalid Apple Developer Team ID."
[[ "$DOCK_SIGNING_IDENTITY" == "Developer ID Application: "*" ($DOCK_RELEASE_TEAM_ID)" ]] ||
  fail "The Developer ID Application certificate must belong to the expected Apple Developer team."
for command in codesign xcrun lipo node python3 curl ditto spctl shasum plutil; do
  command -v "$command" >/dev/null || fail "Missing prerequisite: $command"
done
xcrun --find notarytool >/dev/null
xcrun --find stapler >/dev/null

work="$(mktemp -d "$parent/.dock-release.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
dist="$work/sparkle"
# Fetch/verify the pinned official binary tools; do not use caller-provided
# unsigned executables from an arbitrary Sparkle installation on the Mac.
bash "$src/fetch-sparkle.sh" "$dist"
for tool in generate_keys sign_update; do
  [[ -x "$dist/bin/$tool" ]] || fail "Pinned Sparkle distribution lacks $tool."
done

# Named Keychain account is dedicated to Dock, not other Sparkle applications.
# -p looks up an existing key; it never generates or exports a private key.
account=dock-macos
public_key="$("$dist/bin/generate_keys" --account "$account" -p)"
[[ "$public_key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || fail "No valid existing Dock Sparkle public key."
feed_url="https://dock-harness.vercel.app/updates/macos/appcast.xml"
# Refuse stale versions/key substitutions: verify the current signed public
# feed against the existing Keychain key before authoring its successor.
# No redirect, credentials, or cookie jar. 404 is accepted ONLY on bootstrap.
prior="$work/previous.xml"
status="$(curl -q --silent --show-error --proto '=https' --tlsv1.2 \
  --connect-timeout 10 --max-time 30 --max-filesize 262144 \
  --header 'Cache-Control: no-cache' --output "$prior" --write-out '%{http_code}' "$feed_url")"
case "$status" in
  200)
    [[ "$bootstrap" == 0 ]] || fail "Feed exists; do not bootstrap or rotate keys."
    "$dist/bin/sign_update" --account "$account" --verify "$prior"
    ;;
  404)
    [[ "$bootstrap" == 1 ]] || fail "No appcast found. Investigate or explicitly bootstrap the first official release."
    ;;
  *) fail "Official release channel returned HTTP $status. Do not sign a successor." ;;
esac

app="$work/Dock.app"
# The ordinary script builds a local ad-hoc bundle. It cannot publish or
# install a release. The release lane alone applies a Developer ID identity.
DOCK_SPARKLE_DISTRIBUTION="$dist" DOCK_UPDATE_PUBLIC_KEY="$public_key" \
  bash "$src/build.sh" "$app"
plist="$app/Contents/Info.plist"
value() { plutil -extract "$1" raw "$plist"; }
[[ "$(value CFBundleIdentifier)" == so.shipyard.dock.desktop &&
   "$(value DockSourceRevision)" == "$revision" && "$(value DockSourceTree)" == clean &&
   "$(value SUPublicEDKey)" == "$public_key" && "$(value SUFeedURL)" == "$feed_url" &&
   "$(value SUVerifyUpdateBeforeExtraction)" == true && "$(value SURequireSignedFeed)" == true &&
   "$(value SURequireFeedBundleIdentifier)" == true &&
   "$(value SUSignedFeedFailureExpirationInterval)" == 0 &&
   "$(value SUAllowsKeyRotationBeforeExtraction)" == false &&
   "$(value SUAllowsPackageUpdates)" == false &&
   "$(value SUAllowsAutomaticUpdates)" == false && "$(value SUEnableAutomaticChecks)" == false &&
   "$(value SUAutomaticallyUpdate)" == false &&
   "$(value SUEnableSystemProfiling)" == false && "$(value SUEnableJavaScript)" == false ]] ||
  fail "Release bundle identity, source provenance or signed-update policy did not match."
version="$(value CFBundleShortVersionString)"
build="$(value CFBundleVersion)"
[[ "$version" =~ ^[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$ &&
   "$build" =~ ^[1-9][0-9]{0,8}$ && "$build" -gt 6 ]] || fail "Bump the official version/build beyond 1.2.2 (6)."
[[ "$(lipo -archs "$app/Contents/MacOS/DockDesktop")" == arm64 ]] ||
  fail "The real application must be native Apple silicon."
if [[ "$status" == 200 ]]; then
  python3 "$src/release-appcast.py" check-previous --previous "$prior" --version "$version" --build "$build"
else
  python3 "$src/release-appcast.py" check-bootstrap --version "$version" --build "$build"
fi

# Immutable versioned ZIPs must not be overwritten even if the feed is stale.
# Reject redirects, 2xx responses, transient failures and all other outcomes.
archive_url="${feed_url%/*}/Dock-$version.zip"
archive_status="$(curl -q --head --silent --show-error --proto '=https' --tlsv1.2 \
  --connect-timeout 10 --max-time 30 --header 'Cache-Control: no-cache' \
  --output /dev/null --write-out '%{http_code}' "$archive_url")"
[[ "$archive_status" == 404 ]] ||
  fail "Versioned archive returned HTTP $archive_status, not 404. Never overwrite an existing version."

# Sign nested code inside-out with Apple's hardened runtime and timestamp.
# Do not use --deep when signing. The Downloader's upstream entitlements
# must survive re-signing. Sparkle's official guide documents these paths.
# https://sparkle-project.org/documentation/sandboxing/
framework="$app/Contents/Frameworks/Sparkle.framework"
sparkle="$framework/Versions/B"
for code in "$sparkle/XPCServices/Installer.xpc" "$sparkle/XPCServices/Downloader.xpc" \
  "$sparkle/Autoupdate" "$sparkle/Updater.app"; do
  [[ -e "$code" ]] || fail "Unexpected pinned Sparkle layout: $(basename "$code")"
done
sign() { codesign --force --options runtime --timestamp --sign "$DOCK_SIGNING_IDENTITY" "$@"; }
verify_team() {
  local actual
  actual="$(codesign -d --verbose=4 "$1" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
  [[ "$actual" == "$DOCK_RELEASE_TEAM_ID" ]] ||
    fail "Signed object has a different or missing Apple TeamIdentifier."
}
sign "$sparkle/XPCServices/Installer.xpc"
sign --preserve-metadata=entitlements "$sparkle/XPCServices/Downloader.xpc"
sign "$sparkle/Autoupdate"
sign "$sparkle/Updater.app"
sign "$framework"
sign "$app"
for code in "$sparkle/XPCServices/Installer.xpc" "$sparkle/XPCServices/Downloader.xpc" \
  "$sparkle/Autoupdate" "$sparkle/Updater.app" "$framework" "$app"; do
  verify_team "$code"
done
codesign --verify --deep --strict --verbose=2 "$app"
codesign --verify --strict -R='anchor apple generic and identifier "so.shipyard.dock.desktop" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"

# Notary submission archive is private to the authorized Apple notary service.
# Staple to app after approval, and create a fresh final ZIP preserving symlinks.
ditto -c -k --sequesterRsrc --keepParent "$app" "$work/notary-submission.zip"
xcrun notarytool submit "$work/notary-submission.zip" --keychain-profile "$DOCK_NOTARY_PROFILE" \
  --wait --timeout 20m --output-format json > "$work/notary-result.json"
submission="$(python3 - "$work/notary-result.json" <<'PY'
import json, sys, uuid
result = json.load(open(sys.argv[1]))
ident = str(uuid.UUID(result["id"]))
if result.get("status") != "Accepted":
    sys.exit(f"Notarization did not return Accepted: {result.get('status')}; submission {ident}")
print(ident)
PY
)"
# Review service diagnostics before any artifact is marked distributable.
xcrun notarytool log "$submission" --keychain-profile "$DOCK_NOTARY_PROFILE" "$work/notary-log.json"
python3 - "$work/notary-log.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
issues = data.get("issues") or []
if data.get("status") != "Accepted" or issues:
    for issue in issues:
        print(issue.get("severity", "issue"), issue.get("message", ""), file=sys.stderr)
    sys.exit("Notary diagnostics must be resolved before preparing a release.")
PY
xcrun stapler staple "$app"
xcrun stapler validate "$app"
codesign --verify --deep --strict --verbose=2 "$app"
spctl --assess --type execute --verbose=4 "$app"

stage="$work/publish"
mkdir "$stage"
archive="$stage/Dock-$version.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$archive"
# Validate the exact final distribution, not just the pre-archive bundle.
mkdir "$work/verification"
ditto -x -k "$archive" "$work/verification"
verified="$work/verification/Dock.app"
verify_team "$verified"
verified_framework="$verified/Contents/Frameworks/Sparkle.framework"
for code in "$verified_framework/Versions/B/XPCServices/Installer.xpc" \
  "$verified_framework/Versions/B/XPCServices/Downloader.xpc" \
  "$verified_framework/Versions/B/Autoupdate" "$verified_framework/Versions/B/Updater.app" "$verified_framework"; do
  verify_team "$code"
done
codesign --verify --deep --strict --verbose=2 "$verified"
codesign --verify --strict -R='anchor apple generic and identifier "so.shipyard.dock.desktop" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$verified"
xcrun stapler validate "$verified"
spctl --assess --type execute --verbose=4 "$verified"

# Sign final immutable ZIP and entire feed with the dedicated Keychain key.
# Sparkle embeds its signed-feed comment and signature in appcast.xml itself.
signature="$("$dist/bin/sign_update" --account "$account" -p "$archive")"
python3 "$src/release-appcast.py" create --version "$version" --build "$build" \
  --archive "$archive" --signature "$signature" --output "$stage/appcast.xml"
"$dist/bin/sign_update" --account "$account" --verify "$archive" "$signature"
"$dist/bin/sign_update" --account "$account" "$stage/appcast.xml"
"$dist/bin/sign_update" --account "$account" --verify "$stage/appcast.xml"
python3 "$src/release-appcast.py" verify --version "$version" --build "$build" \
  --archive "$archive" --signature "$signature" --feed "$stage/appcast.xml"

(cd "$stage" && shasum -a 256 "Dock-$version.zip" appcast.xml > SHA256SUMS)
printf 'Source: %s\nVersion: %s (%s)\nNotary submission: %s\nApple Team ID: %s\nSparkle public key: %s\n' \
  "$revision" "$version" "$build" "$submission" "$DOCK_RELEASE_TEAM_ID" "$public_key" > "$stage/release-proof.txt"
[[ ! -e "$out" && ! -L "$out" ]] || fail "Output appeared during preparation."
mv "$stage" "$out"
printf 'Verified notarized release prepared in %s. No update has been published or installed.\n' "$out"
