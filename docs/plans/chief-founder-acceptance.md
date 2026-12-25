# Founder acceptance · from a question to a reviewed result

This local desktop evaluation has two linked scenarios. Each uses a disposable database so it can assert exact counts. The scripted partner, edits, answers and provider telemetry are fictional. It tests handoffs, permissions and recovery. It does not evaluate research quality, provider billing, delivery or scheduled execution.

## Repeat the harness

Use an isolated Linux checkout, Node 24, locked dependencies in the root, scripts/agency and scripts/builder-adapter, and trusted local Chromium and PostgREST executables. No application configuration or account is needed. Keep port 3457 free. The temporary sibling UI copies only the relevant app routes, mounts the existing WorkClient without the authenticated server wrapper, and serves on loopback. Browser requests are intercepted. API handlers use synthetic identities and real local PostgreSQL/PostgREST. The fixture skips type validation for the reduced UI tree. Build and typecheck the full app independently.

```sh
export POSTGREST_BIN=/absolute/path/to/postgrest
export CHROME_PATH=/absolute/path/to/chromium
bash scripts/builder-adapter/check-chief-desktop.sh
node --test scripts/builder-adapter/chief.test.mjs
DESKTOP_ONLY=1 NODE_PATH="$PWD/scripts/agency/node_modules" node scripts/check-artifact-review.mjs
```

Use a Chromium executable appropriate to the local host. The browser tests use an isolated synthetic profile. Never deploy the temporary lab or point it at hosted endpoints.

## Acceptance criteria

1. From Chief, inspect the exact fourteen-day partner boundary and open a saved pipeline. Keep an unsent delegation in the composer while revising the HTML. Reload. At 890, 1099, 1100 and 1440 desktop CSS pixels, Open v1 must show the original and Open v2 the updated table. Neither can change the saved artifact. Review latest from the v1 message opens the current editable version. A missing version must stay unavailable. Existing history retains its 100-entry bound. Verify sandbox, mismatch, wrong user, project and workspace denials. Reopen a private Station copy and check it stays out of other scopes.
2. In the dedicated approval case at 1440 × 900, request one unsent Fir follow-up in a scoped thread. Require one proposed brief and zero runs before the click. Approve once and drop the committed response. Reload to one queued run. Release the captured post-response callbacks once. Follow Inspect in Work to the exact brief, then return to the exact Chief conversation and reload. Require one scoped attempt, one model event, one terminal event, one ledger row and one result with matching run and brief IDs. No receipt in the sibling thread. Reject any extra browser mutation. Unknown provider metering must remain unavailable in both views even when a queue debit exists.
3. Keep the ordinary unmarked route. Synthetic post-response callbacks do not demonstrate Vercel Cron or provider exactly-once guarantees. Run any future founder evaluation only on a confirmed isolated origin, with synthetic projects, outgoing integrations disabled, no live inference and a separate log of deliberate approvals versus repeated prompts, context switches and missing evidence.

## Native hold

desktop/main.swift selects development only when DOCK_WORKSPACE_URL equals http://localhost:3000/work exactly. Other strings fall back to the hosted workspace. The Linux lab uses port 3457 and cannot serve as a Mac override. Before a future separately approved Mac test, verify the controlled server, final top-level WKWebView URL and JavaScript location.origin agree with the isolated localhost origin before typing or pasting anything and after every navigation. Stop on redirect or mismatch. No Mac runner, installer, signed-in account or pilot activation is part of this check.
