# Verifying a Builder fix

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
