# Harness conformance and delivery evidence

Conformance means an exact checkout passed every offline unit suite and the isolated real-PostgreSQL, PostgREST, Nanocode fixture and desktop Chromium labs. It is **not** evidence of actual inference quality, hosted identity or worker deployment, a real GitHub write, production spend, or native AppKit/WKWebView behavior.

The CI lane keeps the supported Node 22 production build and uses Node 26.15.1 for the existing Pinpoint network-permission tests. It installs locked adapter dependencies, verifies the pinned Nanocode, PostgREST and pgvector archives, and invokes `scripts/builder-adapter/check-conformance.sh`. That runner requires production CSS, Chromium (including the report Board test), PostgREST, the pinned SDK, and runs the complete non-live unit inventory, full migration fixture, adapter tests and the existing isolated Chief desktop lab. It refuses silent skips. It deliberately excludes live tests (which can write to a configured Supabase project), strips inherited application environment variables and supplies synthetic credentials only inside fixtures. The output records the tested checkout SHA and fixture tool versions. Native macOS is not measured by this Linux job.

Reproduce locally after `npm ci`, `npm run build`, `npm ci --prefix scripts/builder-adapter`, and preparation of fixture dependencies per `docs/plans/builder-blueprint.md`. Use absolute paths to the same pinned binaries and archives. `CHROME_BIN` can be a local wrapper that launches Chromium with the necessary sandbox flags only for isolated fixtures; `CHROME_PATH` is the browser binary. Run:

```sh
CHROME_PATH=/path/to/chromium CHROME_BIN=/path/to/fixture-chromium \
POSTGREST_BIN=/path/to/postgrest NANOCODE_ARCHIVE=/path/to/pinned.tgz \
bash scripts/builder-adapter/check-conformance.sh
```

At production #69 (a6e8d728e5be970dfa0f47b7575dc4152f1e1af7), expanding the hard-coded CI test list to all non-live unit files initially exposed three failing tests (891 passed, two browser tests skipped because they were not configured). Two failures were caused by the fake SQL comparison of a timestamptz to the literal `now`; the third was a test-only import hook that resolved alias imports but not extensionless relative Dock library imports. The fixes retain the actual assertions and do not change runtime code. The fixture now also refuses expired/null leases.

## Actual founder-delivery scorecard (separate, authorized canaries)

Use the existing `lib/factory/benchmark.ts` partnership baseline/holdout and `lib/factory/blueprint.ts` receipt replay. Do not call their in-memory synthetic preview a delivery. Level the same pinned model, tool budget, tasks and exact repository baseline across candidates; keep independent holdout assertions outside model prompts. Distinguish simulated, isolated integration, hosted canary and actual founder delivery. Aggregate all attempted jobs (including incomplete and unknown), not only successes. Report first-pass and repeated verified completion, median time to verified result, corrective founder interventions aside from intended approval, model/tool calls, observed billed cents per verified outcome, and costs or outcomes still unknown. Do not replace a missing metering receipt with zero. A single unauthorized write, leakage, duplicate charge or approval bypass is a release blocker regardless of score.

1. Partnership pipeline analysis and revision: baseline and holdout preserve weighted forecast, sort/filter and exact inclusive UTC day 14 boundary, with exact persisted artifact version and same-thread reopen.
2. Code regression: pin reviewed repository/base commit, independently reproduce a hidden regression failing at base and passing the proposed exact GitHub commit, including existing tests. A model critic verdict alone is not proof.
3. External PR report: an owner-authorized reporting-only client submits one real report; identical input replay returns the same Board card, no new run/task/approval/debit; unverified until independently checked against GitHub.
4. End-to-end founder task: actual Dinghy/Chief conversation → one staged specialist brief → owner approval bound to exact evidence and budget → reviewed draft PR. Verify the precise run, approval, PR URL/repo/base/head/diff and test check IDs independently. No merge or deploy unless authorized. Reopen on Mac and web under the same account, then verify different-account isolation. Inject lost ACK, interrupted stream/worker, revoked authorization, changed owner or pairing, stale base and ambiguous GitHub write; verify durable IDs, no repeats, no invented success or data leak.

Production authorization, old worker/deployment retirement, hosted isolation, current role grants, provider hard spend ceiling and actual native Mac smoke remain separate gates. No live test is launched by this CI lane.
