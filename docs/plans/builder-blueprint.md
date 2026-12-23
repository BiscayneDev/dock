# From a Builder request to a measured business outcome

Working plan against BiscayneDev/dock main `bb53e1044d8377bdf2487852bf2effe1e17c237f`.
Update the checkboxes, pinned cases and evidence with each change. Source review says nothing about deployment.

## Try the local slice

Use Node 26 and the repository lockfile. No login, tokens, connectors or network are needed for replay.

```sh
DOCK_BUILDER_REPLAY=1 node bin/shipyard.js runs benchmark
node --test test/builder-replay.test.mjs
```

With the same server flag in an existing local Dock session, open **Work → Projects → Builder benchmark**.
Expand a case for the stage evidence. The CLI also emits the synthetic case, receipt chains and timing as JSON.
Redirect stdout to a private local file to retain that synthetic report. There is no import path from real runs.
When disabled the CLI follows its existing usage error and Projects omits the panel.

## 0 · Audit and baseline

- [x] Inspect main, branches and open PRs. The open launch preparation / review UUID work is independent.
  No Nanocode adapter found. Leave the parallel source index and engine work untouched.
- [x] Baseline on unchanged paths was 79 passing Node tests across Beacon, critic, decisions,
  task runs, resume, economics, runs CLI and Pinpoint fixtures. Re-run with Node 26 for full Pinpoint isolation tests.
- [x] Map existing controls below. The readiness criterion is a named authority for every side effect.
  Rollback is documentation-only.

| Authority | Reuse | Remaining integration |
| --- | --- | --- |
| `docs/plans/2026-12-08-venture-launch-os.md`, `lib/studio.ts`, `app/work/WorkClient.tsx` | Venture goals, Chief prompts and Projects | Tie a request to an outcome and case ID |
| `lib/queue.ts`, `lib/worker.ts`, `app/api/worker/tick/route.ts` | Tenant and actor, lease, event stream, Chief, bounded worker calls | Persist one immutable binding on enqueue and reduce events under the lease |
| `lib/task-runs.ts`, `lib/run-resume.ts`, `lib/run-economics.ts` | Spend, checkpoints, retry and economics rules | Enforce both run and aggregate caps before calls, preserve failed spend |
| `lib/decisions.ts`, `app/api/decisions/store.ts`, `app/api/runs/[id]/approve/route.ts` | Canonical hashes, expiry, verdict and resume | Require exact current spec and preview decisions, never infer consent from a legacy empty body |
| `lib/artifact-store.ts`, `lib/revise-artifact.ts`, `lib/tinker/runs.ts`, `lib/tinker/access.ts` | Scoped artifact versions and Tinker drafts | Pin version and base commit, invalidate review on edit |
| `lib/inference/shipyard-capture.ts`, `lib/critic-gate-server.ts`, `lib/critic-gate.ts` | Per-call cost and served model, staged source, critique parser | Load trusted author and reviewer receipts for the same version |
| `lib/builder-verification.ts`, `lib/pinpoint-sandbox.ts`, `scripts/pinpoint-regression.mjs` | Existing before/after regression evidence | Require exact base and output hashes where applicable, otherwise deterministic assertions |
| `scripts/graphify_index.py`, `lib/source-recall.ts`, `lib/beacon-recall.ts` | Commit-pinned source and bounded recall | Record index revision, omit stale or foreign context |
| `lib/beacon-quality.ts`, `lib/beacon.ts`, `lib/run-learning.ts` | Quality, evidence and existing lesson path | Keep synthetic reports isolated, promote only approved real evidence |

## 1 · Builder contract

- [x] Implement a closed, typed recipe and pure receipt projection in `lib/factory/blueprint.ts`.
  Depend on phase 0 rules. Accept a successful replay only after both owner gates, distinct known model
  families, six deterministic checks and a local preview. Missing evidence cannot pass.
- [x] Exercise replay through `bin/shipyard.js`. Verify prefix retries, conflicting IDs, tenant changes,
  denied approvals, exhaustion, review identity and invalid graphs in `test/builder-replay.test.mjs`.
- [x] Offline adapter pilot. Reuse the queue and Inbox route with synthetic events and two distinct
  artifact-bound owner decisions. See the procedure below. Rechecked main at the same commit.
- [ ] Before enabling persistent enrollment, adapt trusted service-role events under real RLS.
  Pin the binding server-side, compare expected predecessor and artifact version atomically, check revocation
  on resume and prove two concurrent resumes produce one accepted transition. A hash alone does not authenticate
  a receipt. Never accept the replay object from a client as authority.
- [ ] Then use the existing Chief, Builder, critic, verification and Inbox paths under a separate rollout gate.
  Require a material spec decision and a fresh delivery decision. Stop at staged PR or preview.
  Test stale decisions, owner change, skipped checks and crash after staging. No merge or live execution here.

Rollback by unsetting DOCK_BUILDER_REPLAY. Future integration must stop new enrollment, park pending
actions and preserve the audit trail. Never fall back to a less restrictive path for an enrolled run.

### Queue and Inbox pilot

Run in a disposable checkout with Node 26. Install the locked dependencies once, including the existing
agency esbuild dependency used to bundle the handler in the test. These installation steps need package
registry access. The tests themselves use no service credentials or network.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix scripts/agency --ignore-scripts --no-audit --no-fund
node --test test/builder-replay.test.mjs test/builder-inbox.test.mjs
```

1. `lib/factory/pilot.ts` requires NODE_ENV=test, DOCK_BUILDER_REPLAY=1 and explicit in-process
   registration of the mock client. No production caller registers one. The replay flag alone cannot
   enroll runs. The test injects dashboard fixture outputs for non-owner stages only.
2. `lib/queue.ts` checks the owner, workspace and grants before insertion and pins the actual assigned
   run ID, prompt, snapshot, recipe, grants and ceiling on the trusted queued event. The payload marker
   selects the isolated path. A missing marker or missing pin fails closed.
3. `lib/worker.ts` leases through executeQueuedRunById and calls processRun. The pilot handler in
   `lib/factory/worker.ts` replays builder_step events, renews the lease, checks estimates before
   each adapter call and records debits through addSpend. The harness uses two synthetic 2-cent debits
   to test accounting. These are test counters, never measured inference costs.
4. Each gate creates its own Inbox card before parking. Its action ID is the predecessor hash including
   all earlier receipts. The existing `components/inbox/DecisionCard.tsx` sends the displayed artifact
   hash to `app/api/decisions/[id]/route.ts`. The pilot requires it, forbids critic overrides, checks
   the current chain, claims the pending decision once and appends the verdict before requeueing.
   A legacy approval without that bound action cannot advance this pilot. The worker requires both a
   grant and the corresponding owner verdict. A rejected spec cancels the run.
5. The integration test runs the real enqueue, lease, run, Inbox item mapping, PATCH, verdict and
   completion functions. Supabase queries, session, stage results, critique lookup and connector
   hooks use in-process doubles. The test explicitly kicks the worker after each decision. Expect two
   cards, one revision, ten accepted steps and one local preview. No real PR, preview hosting or model call.

**Release blockers.** No real Supabase, browser session, background cron, Chief, Builder, reviewer,
Pinpoint sandbox or Inference adapter was exercised in this pilot. The database double models conditional
updates, not PostgreSQL transactions. Production requires an atomic insert plus trusted pin, atomic
lease-bound event and spend commits, and reconciliation of interrupted claims, grants and verdicts.
Owner session access to task_run_events is read-only under the original queue migration. Verify service-role
writes and RLS against a disposable database before enabling any enrollment. Recheck capability revocation
and artifact storage against the authoritative service on every resume. Test crashes between writes and
concurrent workers against that database. Keep the feature disabled until these checks pass.

### Contract boundary

Inspired by Warp's MIT [Open Factory Spec v0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/main/SPEC.md),
[factory definitions](https://docs.warp.dev/factories/factory-as-code/), [benchmarks](https://docs.warp.dev/factories/benchmarks/)
and [measurement](https://docs.warp.dev/factories/measure-and-improve/).
This is a Dock internal format with no OFS interoperability claim. It borrows the concepts of pinned
workers, named stages, transitions and task assertions. No YAML parsing, imports, runner commands, remote
resolution, secrets, executable prompts or user-supplied components.

Only the exact `definition()` object for `dock.builder/1` is supported. Any change requires code review,
a version bump and updated hash tests. The fixed topology is request → spec → consent → build → review →
verify → approval → stage → staged. Review or verification can return to build once. The pilot treats
every spec as material. Eleven accepted receipts maximum, independent of the worker's own step limit.
Only draft, inspect, assert and preview grants, exactly. The server-supplied budget may narrow the 100-cent
recipe ceiling. These limits are synthetic policy fixtures and authorize no spend.

Dock's canonical artifact hash binds the definition, run, owner, workspace, grants, cap and initial snapshot.
Synthetic initialCommit is the first 40 hex characters of the case suite digest, never a real Git reference.
Every receipt references its predecessor. Replay identical IDs once and reject divergent reuse.
Fixture IDs and actor/model labels are simulated. No persistent queue state, money actions or real approvals change.

## 2 · Comparable replay

- [x] After phase 1 replay passes, run `lib/factory/benchmark.ts` against two fictional portfolios.
  Freeze prompts, rows, expected results, UTC date, budget, recipe and assertions in partners/1.
  Score pipeline, weighted revenue, filtering and sorting on the first draft. Request contact dates
  and stale flags, then rerun all six checks. The mock critic checks column coverage separately.
  One revision is consumed. These are dashboard data functions with no browser or generated app.
- [x] Compare mock-v1 and mock-v2 on identical inputs including a second fixed holdout.
  Expected verified counts are 0/2 and 2/2 because only the latter includes day 14.
  This is a seeded regression test. The public holdout is a regression guard, unsuitable for generalization claims.
  Wall time measures local replay. Human decisions are simulated. Zero receipt debits represent offline execution.
  Model cost is unknown. Include failed attempts in total cost, identify estimates and return null for
  incomplete totals or no verified successes when computing cost per success.
- [ ] After trusted event binding, add owner opt-in export with a field allowlist, synthetic substitutions,
  preview and deletion. Reject identifiers, secrets, raw conversations and connector output. Compare actual
  Builder and optional Nanocode only after engine availability and authorization via Shipyard Inference.
  Same pinned task, budget, independent scorer and unseen holdout. Keep failures and unpriced calls.

Rollback by disabling replay and retiring the affected case version. Preserve prior denominators.

## 3 · Improvement under review

- [x] `components/work/BuilderReplay.tsx` shows stage history, evidence, simulated interventions, elapsed
  time and unknown cost in Projects. Use Beacon's in-memory report with excluded synthetic evidence.
  Two boundary failures produce one draft skill suggestion. Nothing is saved to memory or applied.
- [ ] After phase 2 real evidence, group distinct failed runs by assertion and version inside a tenant.
  Diff a versioned candidate against its parent. Require equal coverage, no holdout regression, explicit
  cost/latency tradeoffs and owner approval bound to the diff. Unknowns require investigation.
  Independently approve every policy, capability, network or spending change. Roll back to the prior
  pinned version for new runs only. Existing runs retain their binding.

## 4 · Business reuse, design only

- [ ] Wait for a verified real Builder pilot. Growth can stage campaign copy with a claims check.
  Research can stage a sourced memo with citation coverage. Ops can stage a reconciliation with balanced totals.
  Partnership qualification can stage a ranked pipeline with stale-contact checks. Track accepted leads,
  source accuracy or reconciliation exceptions separately from workflow completion. Each delivery needs
  its own owner gate. No outreach, payments or publication from replay.
- [ ] Later, evaluate an immutable Buoy catalog with reviewed capability manifests, revocation,
  tenant grants and Inference metering. Prove revoked components cannot start, then pilot one additional
  workflow. Roll back by removing catalog eligibility while retaining the pinned evidence. No marketplace
  or separate scheduler in this plan.
