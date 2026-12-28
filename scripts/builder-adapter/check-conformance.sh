#!/usr/bin/env bash
# Offline conformance only: requires the production build and locked dependencies.
# Hosted lease/credentials, real provider spend and native macOS are separate gates.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHROME_PATH:?set CHROME_PATH to an executable Chromium}"
: "${CHROME_BIN:?set CHROME_BIN to an executable Chromium wrapper for fixture probes}"
: "${POSTGREST_BIN:?set POSTGREST_BIN to an executable local PostgREST}"
: "${NANOCODE_ARCHIVE:?set NANOCODE_ARCHIVE to the pinned fixture SDK archive}"
for executable in "$CHROME_PATH" "$CHROME_BIN" "$POSTGREST_BIN"; do
  [[ "$executable" = /* && -x "$executable" ]] || { echo "Invalid fixture executable" >&2; exit 2; }
done
[[ "$NANOCODE_ARCHIVE" = /* && -f "$NANOCODE_ARCHIVE" ]] || { echo "Invalid fixture archive" >&2; exit 2; }
# Do not let a green unit run substitute for the required Chromium Board probe.
test -d .next/static/chunks
if ! compgen -G '.next/static/chunks/*.css' > /dev/null; then echo 'Production CSS missing' >&2; exit 2; fi
node -e 'if (+process.versions.node.split(".")[0] < 26) throw Error("Pinpoint requires Node 26 network permission controls")'
# A deleted/renamed critical suite must not silently shrink the release gate.
for required in test/{builder-replay,builder-inbox,connector-receipt,connector-replay,run-actor,mcp-ownership,github-proposals,desktop-parity,typography,pinpoint-regression}.test.mjs \
  scripts/builder-adapter/{adapter,rpc,chief-approval,chief-result,chief-browser,chief-home,chief-journey,chief-tinker,mcp-report}.test.mjs; do
  test -f "$required" || { echo "HOLD: missing required suite $required" >&2; exit 2; }
done
lab=$(mktemp -d)
trap 'rm -rf -- "$lab"' EXIT
clean=(env -i PATH="$PATH" HOME="$lab" NEXT_TELEMETRY_DISABLED=1 CHROME_PATH="$CHROME_PATH" CHROME_BIN="$CHROME_BIN" POSTGREST_BIN="$POSTGREST_BIN" NANOCODE_ARCHIVE="$NANOCODE_ARCHIVE" DOCK_TEST_ALL_MIGRATIONS=1)
verify_tap() {
  # Missing summary, any skipped/cancelled/todo tests, or a failing process = HOLD.
  local log=$1
  for outcome in skipped cancelled todo; do
    grep -qx "# $outcome 0" "$log" || { echo "HOLD: missing or non-zero $outcome in $log" >&2; return 1; }
  done
  grep -Eq '^# tests [1-9][0-9]*$' "$log" || { echo 'HOLD: no tests' >&2; return 1; }
}
run_suite() {
  local lane=$1; shift
  echo "--- $lane (isolated fixture; no hosted claims) ---"
  "${clean[@]}" node --test --test-reporter=tap --test-concurrency=1 "$@" | tee "$lab/$lane.tap"
  verify_tap "$lab/$lane.tap"
}
printf 'Conformance checkout: '; git rev-parse HEAD
node --version
"$POSTGREST_BIN" --version
"$CHROME_PATH" --version
# Deliberately do not execute any test named *.live.test.mjs, including the
# existing task-queue suite that can mutate real Supabase rows. Print exclusions.
printf 'Hosted-only exclusions (not measured by this gate):\n'
find test -maxdepth 1 -name '*.live.test.mjs' -print | sort
mapfile -t unit < <(find test -maxdepth 1 -name '*.test.mjs' ! -name '*.live.test.mjs' -print | sort)
((${#unit[@]} > 0))
run_suite unit "${unit[@]}"
# These four suites require the dedicated loopback Next lab and are not skipped.
mapfile -t adapter < <(find scripts/builder-adapter -maxdepth 1 -name '*.test.mjs' \
  ! -name '*.live.test.mjs' ! -name chief-browser.test.mjs ! -name chief-home.test.mjs \
  ! -name chief-journey.test.mjs ! -name chief-tinker.test.mjs -print | sort)
((${#adapter[@]} > 0))
run_suite adapter "${adapter[@]}"
"${clean[@]}" bash scripts/builder-adapter/check-chief-desktop.sh | tee "$lab/desktop.tap"
verify_tap "$lab/desktop.tap"
echo 'PASS: offline conformance only. Hosted/native/model-quality delivery remains unverified.'
