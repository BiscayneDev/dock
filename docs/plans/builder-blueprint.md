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

### Follow-up pilot · Nanocode WASM and disposable PostgreSQL

Base `f8b5e399e282a3c592591828ab6ec813fa7fe8c2` includes the default-off replay in PR #45.
The separate `codex/builder-adapter` worktree adds the following offline checks.

- [x] Pin the optional [TypeScript/WASM release](https://github.com/nanocodexyz/nanocode-ts/releases/tag/build-405c3b6)
  by SHA-256 in `scripts/builder-adapter/runtime.mjs`. Verify before extraction or import. The ordinary
  Dock install, CLI benchmark, server build and live worker never install or invoke it.
- [x] Bind the engine version to the queue pin. Only the build stage enters WASM. A synthetic provider
  returns one read-only tool request and a canned dashboard JSON draft. The host accepts only the pinned
  fixture read. No code mode, hands, workspace tools, search, connectors, credentials or payment calls.
  Deterministic draft hashes must match the existing mock-v2 baseline and revision.
- [x] Preserve the scope, predecessor and revision across SQLite reopen. On a completed turn the SDK
  can omit its short-lived message. Recover the assistant response from that request's bounded event log.
  Capture simulated Shipyard headers using the existing fetch wrapper with an injected offline transport.
  Retain call receipts separately from the result so a replay without dispatch still accounts for cost.
  Unknown prices prevent staging and leave known partial spend visible.
- [x] Exercise real PostgreSQL 17.12 on a disposable loopback-only cluster with a temporary random
  password. Load the queue and decisions SQL against minimal identity tables, emulated auth.uid and
  attribution columns. The test adapter maps the small Supabase query surface to parameterized SQL.
  Check rollback and retry, owner visibility, denied owner event writes, competing leases, concurrent
  votes, expired or substituted gates, wrong workspace, engine substitution and exhausted budgets.
- [ ] Before any real model request, validate protocol translation through an authorized Inference
  deployment, host timeouts, model identity, partial failures and live usage reconciliation.
  Verify production-equivalent RLS, revocation and service-role grants in isolated Supabase. The
  disposable test explicitly wraps selected operations in transactions. Hosted PostgREST does not
  inherit these transactions. Require an atomic lease-checked commit and crash reconciliation there.
  Never hold database locks across a live model call. Remove the adapter registration to roll back.

#### Review evidence

The Node 26.15.1 run passed 195 tests, with zero failures or skips, including Chromium tracker checks.
The deployment and PR #45 checks apply to the preceding base commit only.

| Probe | Observed result |
| --- | --- |
| Real SDK, fake SSE model and fixture host | Two model requests and one read per draft. The initial and revised JSON hashed to the two expected fixture artifacts. |
| Interrupted submit and reopened session | A pending request resumed. A subsequent reopen returned the same output and receipts without a new dispatch. |
| PostgreSQL rollback after both drafts | Retrying the same run reused both local journals. Zero new model or tool calls. Ten distinct accepted steps and two artifact-bound verdicts reached a single local preview. |
| Accounting | Four simulated responses priced at $0.007 each. Each two-response turn rounds up to two cents, yielding four test cents. Actual incurred model spend was zero. |
| Missing second price | A single known test cent survived. Total cost remained unknown and no preview approval was created. |
| Rejection controls | A one-cent cap blocked the two-cent stage. Old spec hash, wrong workspace and swapped engine were rejected. Concurrent owner requests yielded HTTP 200 and 409. |
| Database controls | Two clients contending for a lease produced one winner. An unrelated owner read zero rows across four tables. An authenticated event insert failed with PostgreSQL 42501. |

The rollback test simulates failure by aborting a transaction and reopening the WASM runtime and SQLite files.
It does not kill the OS process mid-dispatch. A missing receipt requires reconciliation. No real provider
quality comparison or production database durability claim is implied.

#### Reproduce on Linux x64 with Node 26

Run the root and agency install commands above first. Download this specific SDK release into a local
cache outside the checkout. Package installation and the download are the only network steps.

```sh
npm ci --prefix scripts/builder-adapter --ignore-scripts --no-audit --no-fund
node scripts/builder-adapter/node_modules/@embedded-postgres/linux-x64/scripts/hydrate-symlinks.js
export NANOCODE_ARCHIVE="$(mktemp)"
curl -fLsS https://github.com/nanocodexyz/nanocode-ts/releases/download/build-405c3b6/nanocode-ts-405c3b6.tgz -o "$NANOCODE_ARCHIVE"
node --test scripts/builder-adapter/adapter.test.mjs
```

The SDK source and PostgreSQL binaries are excluded from this review. Runtime extraction, SQLite
sessions and PostgreSQL state live in a test-owned temporary directory. No production migration is needed.
The Projects and CLI benchmark still report Nanocode missing in their normal runtime. This isolated
harness demonstrates execution and replay mechanics only. Both agent replies and prices are simulated,
so no model leaderboard, quality gain, measured bill or live availability follows from this test.

### Follow-up · Atomic queue and Inbox writes over PostgREST

Base [#46](https://github.com/BiscayneDev/dock/pull/46) at `39d93f69404e24503a400bc13858b07d94c20a29`.
This separate local change is disabled and outside the automatic migration directory.

- [x] `lib/factory/pilot.ts` still requires test mode, explicit replay opt-in and registration
  against the exact client. For the RPC path inject a server-only transaction client, pinned engine
  and server-generated stable `builderRunId`. Reuse that UUID if enrollment times out. The pin includes
  the protocol version. Never expose the transaction client or accept a pin from a browser.
- [x] `db/pilots/builder-v1.sql` adds one nullable run column and two invoker-rights functions.
  Only service_role gets execute access among API roles. Check current owner membership under a
  shared row lock. Restrictive policies narrow 0022 member writes on pilot runs, Inbox cards and
  verdicts. Ordinary member runs remain editable. Members retain workspace read visibility.
- [x] `builder_write_v1` inserts the run and queued evidence together. For each new transition
  lock the run and compare owner, workspace, pin, worker, lease expiry, attempt, predecessor and spend.
  Append the receipt, advance the cursor and charge once. Exact repeats only return a replay marker.
  On unknown pricing, fail with a meter event and retain known costs. Park the request and card
  together. Dock still validates the recipe, evidence, digest and price before writing. SQL trusts
  that server boundary. It cannot authenticate model output or deduplicate a provider call.
- [x] Inbox PATCH checks the session, critic and current artifact before `builder_vote_v1` writes
  the claim, verdict, grant or rejection and run status together. For an interrupted parked claim,
  call internal `reconcilePilot(service, runId, decisionId)` with the registered client.
  This replays the pinned history, checks the artifact and requires exactly one matching durable
  owner verdict decided before expiry. No verdict, conflict or changed authority leaves the run
  parked for owner investigation. Never synthesize a verdict. Repeated recovery cannot grant twice.
- [x] `lib/factory/worker.ts` returns `pilot_interrupted` on an ambiguous transaction.
  Existing queue lease recovery and attempt limits apply. Two owner gates consume two resumes,
  so the default three claims leave no spare claim for a full successful run after a lost lease.
  Recovery can end in a bounded failure. No lock spans model execution.

#### Reproduce on disposable Linux x64

Use the Node 26 and adapter setup above. Fetch the pinned PostgREST binary outside the checkout
or point POSTGREST_BIN to an already verified copy. Run as a non-root user.

```sh
tools_dir="$(mktemp -d)"
curl -fsSL https://github.com/PostgREST/postgrest/releases/download/v16.8/postgrest-v16.8-linux-static-x86-64.tar.xz -o "$tools_dir/pgr.tar.xz"
echo "b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac  $tools_dir/pgr.tar.xz" | sha256sum -c - &&
  tar -xf "$tools_dir/pgr.tar.xz" -C "$tools_dir"
export POSTGREST_BIN="$tools_dir/postgrest"
node --test scripts/builder-adapter/rpc.test.mjs
```

The test starts PostgreSQL 17.12 and PostgREST 16.8 on loopback and signs temporary synthetic
JWTs. It applies 0005, 0012, 0015, relevant 0022 membership policies and the 0032 PayBox origin
trigger against minimal identity tables. Each Supabase JS request has its own HTTP transaction.
The session provider, model, reviewer, prices and connector hooks are fixtures. The separate
adapter suite exercises the actual WASM SDK with a fake host.

**Results.** Nine RPC checks passed including the parent workflow. Two service clients produced
one vote and one debit. Trigger faults rolled back enrollment, card creation, receipt and spend,
claim, verdict, grant and requeue. The periodic worker reclaimed a lease without repeating two steps.
Restarting PostgreSQL preserved the verdict and allowed one grant. Wrong tenant, revoked owner,
member mutation, stale artifact, expired lease or decision, over-budget spend and conflicting replay
were refused. An unknown price stopped the run with two simulated cents retained. The synthetic
happy path completed at four simulated cents with one revision and two gates.

The broader Node 26 run passed 220 tests with no skips. It included both adapter suites, Inbox,
Builder replay, Beacon, critic, approvals, queue, resume, economics, Pinpoint, Studio, connectors,
worker tools and Chromium tracker regressions. TypeScript and targeted ESLint passed. A mock
server render of Work → Projects hid replay with the flag off and showed the fixtures with it on.

#### Gate and rollback

- [ ] Before any hosted rollout, validate the full migration chain, auth gateway, role grants,
  owner transfers, service key isolation, queue retry capacity and capability revocation on isolated
  Supabase. Prove end-to-end SDK plus RPC recovery with provider idempotency and usage reconciliation
  across process loss. Obtain independent approval for real inference, permissions and spend.
  Local PostgREST coverage does not establish hosted Supabase parity. No production enrollment.
- [x] For disposable rollback stop enrollment, drain or explicitly cancel active pilot jobs,
  archive the fence and ledger, then stop the test workers. Run
  `psql "$DISPOSABLE_DB_URL" -X -v ON_ERROR_STOP=1 -f db/pilots/builder-v1-down.sql`
  only against that isolated fixture. The transaction refuses active runs. It removes the two RPCs,
  seven restrictive policies and fence column and reloads the schema cache. Existing events,
  decisions and verdicts remain under the original policies. Remove registration and return the
  application to the base above. The test also destroys its temporary cluster.

### Release gates after [#47](https://github.com/BiscayneDev/dock/pull/47)

The merged base is `b0ef56597a987ba52db6b12c3ae3d16b61b15b12`. The following changes
are under local review. No pilot registration or hosted database changes are part of this step.

- [x] Give only newly enrolled transactional Builder runs four total claims. This allows the
  initial claim, two gate resumes and one recovery. Existing runs retain their original ceilings.
  Four expired leases fail the job. Ordinary queue jobs still default to three claims.
- [x] Exercise the pinned Nanocode WASM SDK, SQLite accounting, Dock queue and Inbox against
  PostgREST together. A subprocess exits after two synthetic requests and before the run receives
  a draft. Reopen the saved turn, make zero repeat calls for that draft, handle a revision,
  collect both owner approvals and account for four simulated cents across two builds.
- [x] Kill the SDK subprocess after the second fake dispatch but before recording its response.
  Reopening a ledger containing an unresolved charge returns no artifact and no new dispatch.
  Record the first simulated cent and the missing second price, then stop with an unpriced event.
  The first recovery test required the same SDK files. The next slice covers loss of both local files.
- [x] Apply all 34 repository SQL files in filename order on disposable PostgreSQL, including
  0021 DAG-aware claim recovery and 0022 workspace membership, before the opt-in SQL.
  Real roles and policies use local JWTs. Auth and Storage objects and default grants are emulated.

Node 26 passed 223 checks with all migrations loaded for the RPC suite, including SDK,
queue, Inbox, Pinpoint, Beacon and Chromium tracker regressions. The reduced fixture separately
passed all 12 RPC checks. Neither run skipped tests. Targeted ESLint passed.

#### Reproduce the full migration check

Use the SDK archive and PostgREST binary from the preceding instructions. Both test modes now
require NANOCODE_ARCHIVE. On Debian 13 x64 use the pinned pgvector extension in the disposable
adapter dependencies only. No system-wide install or database URL is needed.

```sh
set -e
cache="$(mktemp -d)"
native=scripts/builder-adapter/node_modules/@embedded-postgres/linux-x64/native
curl -fsSL https://deb.debian.org/debian/pool/main/p/pgvector/postgresql-17-pgvector_0.8.0-1_amd64.deb -o "$cache/vector.deb"
echo "6e8a457eb252617b66cf7b2908c736127eae43703fffec94492ac131ca921515  $cache/vector.deb" | sha256sum -c -
dpkg-deb -x "$cache/vector.deb" "$cache/extracted"
cp "$cache"/extracted/usr/share/postgresql/17/extension/vector* "$native/share/postgresql/extension/"
cp "$cache/extracted/usr/lib/postgresql/17/lib/vector.so" "$native/lib/postgresql/"
DOCK_TEST_ALL_MIGRATIONS=1 node --test scripts/builder-adapter/rpc.test.mjs
```

- [ ] Verify managed Supabase Auth, gateway, grants, membership transfer and revocation in an
  authorized isolated project. Validate a provider-supported request key and usage lookup with
  Shipyard Inference before allowing paid dispatch. An unresolved ledger entry requires evidence
  from the provider and operator review. Keep enrollment disabled while those gates are open.
- Roll back by stopping the local harness and discarding the cluster. For a retained isolated
  fixture, drain the pilot and follow the down script above, then restore the base. Never
  retroactively change an in-flight attempt cap. Preserve unresolved ledgers for investigation.

### Recovery with an empty worker directory

Local follow-up to `a2393df`. The transactional pilot now includes protocol revision 2 in its
pin. The recipe stays at `dock.builder/1`. Run only on a fresh disposable fixture with the
updated pilot SQL. Drain earlier pilots before replacing that SQL or changing the pin.
The preceding rollback procedure still applies. Do not apply this script over an existing schema.

- [x] Before Nanocode sends each synthetic request, the server reserves its ordinal under
  the current lease, run, pin and predecessor. The second call requires a successful priced
  first call. A competing reservation or stale worker cannot send via this adapter.
  These are separate short RPCs. No SQL transaction spans a model call.
- [x] Save the status, model and price per call. After parsing a draft, save its hash and
  aggregate charge against those exact receipts. The SDK subprocess receives no database
  client. The server mediates its writes. The checkpoint holds no raw draft, tokens or prompt.
- [x] Resume using a new directory and no original SDK files. A complete checkpoint goes
  through ordinary replay, metering, review and the final owner gate. Committing the step
  clears the temporary fields and debits once. The revision has a different predecessor.
- [x] Interrupt a child after the second dispatch but before its response is recorded.
  No resend occurs. Retain the first simulated cent and explicitly mark the second price
  unknown. If both calls are priced but the hash is missing, record the two known cents
  as `builder_incomplete` and stop. Neither failure creates a delivery approval.
- [x] Race two PostgREST clients for the same reservation. Reject a stale attempt, wrong
  worker, premature next dispatch, duplicate price, altered charge, mismatched meter,
  raw draft field and checkpoint replacement.

The full migration run passed 225 Node tests with zero skips, including 14 RPC checks.
Targeted ESLint, TypeScript, the Projects flag smoke test and the production build passed.
The tracker test required restoring the temporary Chromium executable. All tests then passed
together. The build retains six pre-existing tracing warnings.

Use the full migration command above. The fixture tests a real SDK with a fake host and
two distinct directories on one computer. It verifies the receipt chain and simulated preview.
A hash alone cannot restore an actual deliverable. Before enabling real jobs, verify immutable
artifact storage and retrieval by tenant, provider-side billing and idempotency, and the managed
Supabase deployment. The current Inference capture reads usage from responses. It cannot resolve
a lost response. Do not retry an unresolved request without provider evidence. If the final lease
expires before recovery, inspect the run's saved calls before archiving or rolling back.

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
