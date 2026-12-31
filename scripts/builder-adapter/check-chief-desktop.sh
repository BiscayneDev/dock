#!/usr/bin/env bash
# Linux only. Run from the checkout with the locked packages already installed.
# No auth middleware, real API endpoints, secrets or application env files in the lab.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHROME_PATH:?set CHROME_PATH to a local Chromium executable}"
: "${POSTGREST_BIN:?set POSTGREST_BIN to a local PostgREST executable}"
test -x "$CHROME_PATH" && test -x "$POSTGREST_BIN" || exit 2
lab=$(mktemp -d ../dock-chief-lab.XXXXXXXX)
pid=
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  rm -rf -- "$lab"
}
trap cleanup EXIT
mkdir -p "$lab/app/"{tasks,work}
cp -al node_modules "$lab/"
cp -r components lib public desktop package.json tsconfig.json postcss.config.mjs "$lab/"
cp -r app/{assistant,globals.css,layout.tsx} "$lab/app/"
cp app/tasks/TasksBoard.tsx "$lab/app/tasks/"
cp app/work/WorkClient.tsx "$lab/app/work/"
cat > "$lab/app/work/page.tsx" <<'PAGE'
import { Suspense } from "react"
import WorkClient from "./WorkClient"
export default function FixturePage() {
  return <Suspense><WorkClient replay={null}/></Suspense>
}
PAGE
# The partial UI tree is not the production typecheck. Run that separately.
echo 'export default {typescript:{ignoreBuildErrors:true}}' > "$lab/next.config.ts"
clean=(env -i PATH="$PATH" HOME="$(realpath "$lab")" NEXT_TELEMETRY_DISABLED=1)
(cd "$lab" && "${clean[@]}" NEXT_PUBLIC_SUPABASE_URL=https://fixture.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=fictional node_modules/.bin/next build)
(cd "$lab" && exec "${clean[@]}" node_modules/.bin/next start -H 127.0.0.1 -p 3457) &
pid=$!
for attempt in {1..30}; do
  kill -0 "$pid"
  if curl -q -fsS --noproxy '*' --max-time 2 http://127.0.0.1:3457/assistant >/dev/null 2>&1; then break; fi
  sleep 1
done
kill -0 "$pid"
"${clean[@]}" CHROME_PATH="$CHROME_PATH" POSTGREST_BIN="$POSTGREST_BIN" DOCK_CHIEF_BROWSER=1 \
  node --test --test-reporter=tap --test-concurrency=1 scripts/builder-adapter/{chief-browser,chief-home,chief-journey,chief-tinker,dinghy-draft-browser}.test.mjs
