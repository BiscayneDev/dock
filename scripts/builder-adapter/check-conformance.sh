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
  scripts/builder-adapter/{adapter,rpc,chief-approval,chief-result,chief-browser,chief-home,chief-journey,chief-tinker,dinghy-draft-browser,mcp-report}.test.mjs \
  test/{shipyard-connect.test.ts,shipyard-connect-server.test.ts,skill-commands.test.js,pinpoint-citations.mjs,work-run-receipt.test.mjs} \
  scripts/check-work-run.mjs; do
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
  echo "--- $lane (${#} files; isolated fixture; no hosted claims) ---"
  "${clean[@]}" node --test --test-reporter=tap --test-concurrency=1 "$@" | tee "$lab/$lane.tap"
  verify_tap "$lab/$lane.tap"
}
printf 'Conformance checkout: '; git rev-parse HEAD
node --version
"$POSTGREST_BIN" --version
"$CHROME_PATH" --version
# Deliberately do not execute any test named *.live.test.*, including the
# existing task-queue suite that can mutate real Supabase rows. Print exclusions.
printf 'Hosted-only exclusions (not measured by this gate):\n'
{ find test -type f -name '*.live.test.*' -print; find scripts/builder-adapter -maxdepth 1 -type f -name '*.live.test.*' -print; } | sort
# These standalone payment laboratories remain separate because their runtime test
# dependencies are not locked in Dock. Do not equate this gate with payment validation.
printf '%s\n' 'Other standalone exclusions (unlocked fixture dependency):' \
  'test/paybox-budget.pg.mjs — embedded-postgres and pg in the separate test installation' \
  'test/paybox-budget.integration.mjs — @electric-sql/pglite in the separate test installation'
mapfile -t unit < <(find test -type f \( \
  -name '*.test.mjs' -o -name '*.test.js' -o -name '*.test.ts' -o -name '*.test.cjs' -o -name '*.test.mts' -o -name '*.test.cts' \) \
  ! -name '*.live.test.*' -print | sort)
unit+=(test/pinpoint-citations.mjs)
((${#unit[@]} > 0))
run_suite unit "${unit[@]}"
# These four suites require the dedicated loopback Next lab and are not skipped.
mapfile -t adapter < <(find scripts/builder-adapter -maxdepth 1 -type f \( \
  -name '*.test.mjs' -o -name '*.test.js' -o -name '*.test.ts' -o -name '*.test.cjs' -o -name '*.test.mts' -o -name '*.test.cts' \) \
  ! -name '*.live.test.*' ! -name chief-browser.test.mjs ! -name chief-home.test.mjs \
  ! -name chief-journey.test.mjs ! -name chief-tinker.test.mjs ! -name dinghy-draft-browser.test.mjs -print | sort)
((${#adapter[@]} > 0))
run_suite adapter "${adapter[@]}"
"${clean[@]}" bash scripts/builder-adapter/check-chief-desktop.sh | tee "$lab/desktop.tap"
verify_tap "$lab/desktop.tap"
# The standalone exact Work receipt browser fixture is deliberately outside the
# unit/adapter discovery paths. Execute it once under the same clean environment
# and TAP gate; a missing fixture or failed Chromium check is a release hold.
run_suite work-receipt scripts/check-work-run.mjs
echo 'PASS: offline conformance only. Hosted/native/model-quality delivery remains unverified.'
