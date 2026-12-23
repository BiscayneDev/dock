# Verifying a Builder fix

## Automatic cloud checks

When Builder stages a JavaScript or TypeScript repair through Dock, it is instructed to include a self-contained test. Approving the draft PR in Inbox or Dinghy queues verification. The repository must be enrolled in Beacon and accessible through the workspace GitHub connection. Approval creates the draft, never merges it.

Include exactly one `test/pinpoint-<slug>.mjs` with a named function and one to eight source paths. For example, a fixture for a rounding bug could look like this.

```js
// @pinpoint round
// @sources src/money.ts
import assert from "node:assert/strict"
import { round } from "../src/money.ts"
assert.equal(round(1.2), 1, "PINPOINT_REGRESSION")
```

Use reviewed synthetic data. Only existing JS or TS modules, relative imports and Node built-ins are supported. The changed implementation must be present in both commits. Missing scenarios, stale evidence and untraceable calls remain unverified.

The authenticated minute worker leases one pending event at a time. It rechecks ownership, approval, output and the GitHub parent and file identities. A fresh Vercel sandbox installs pinned tools, then denies network traffic before receiving source files. The worker stores a compact verification on the existing run. Infrastructure errors are retried up to three total attempts. Credentials stay outside the test environment. No manual runner token is required.

See Knowledge → Beacon for the latest check and the Pinpoint regression skill. Two distinct verified repositories and a 75% threshold enable guidance for later matching Builder tasks. Repeated passes in one repository count once. Each failed rerun counts against the threshold. Receiving guidance does not count as a successful test. The normal Beacon history window applies.

## Manual verification of an isolated function

Use Dock MCP's `dock_file_run` with Builder in explore mode. Request one self-contained replacement function as plain text. Review it in isolation and commit it verbatim with a synthetic regression scenario. The fix should have one parent. Import only the source files you list and Node built-ins. Use an uncaught strict assertion with the message `PINPOINT_REGRESSION` for the original bug.

Run from the repository root with Node 26, development dependencies installed and a separate workspace owner token in `DOCK_AGENT_TOKEN` with read and approve scopes. Enroll the repository in Beacon first.

```sh
node scripts/verify-builder.mjs --repo BiscayneDev/dock \
  --base "$BASE_SHA" --fix "$FIX_SHA" --run "$BUILDER_RUN_ID" \
  --scenario test/pinpoint-citations.mjs --function checkReply \
  --summary 'Links with parentheses match only their complete source' \
  lib/beacon-quality.ts lib/critic-gate.ts
```

The verifier stages only the named files from Git, using the same scenario from the fix for both runs. It checks that Builder's output was added, requires the expected failure followed by success and looks for the same function in both traces. It submits a compact report via `dock_submit_verification` and checks it with `dock_get_run`. Open Knowledge → Beacon for the latest check.

Use reviewed code and synthetic data only. Node permissions limit the test process, but cannot contain hostile code. Keep credentials away from untrusted checkouts. Raw traces stay in temporary storage. The summary, paths and commit IDs are visible in Dock, so keep them free of secrets.

Beacon trusts the owner-operated runner for execution. It checks the report shape, token separation, workspace, enrolled repository and exact output hash. It does not replay Git commits on the server or prove overall correctness. A failed verifier invocation does not submit a new report. The displayed result refers to the specific tested commits only.
