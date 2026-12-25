# Chief specialist handoff • local review

Base `a804c66aa72401cd6d7d2800246272498fb6b18e` (Chief #53). Review branch `codex/chief-specialist-gated`. No production schema or flag changes. No production validation of this branch.

## Release decision and mixed-version protocol

This supersedes the 3bbb243 review. **Hold activation.** No production opt-in exists. The test-only SQL is isolated in `db/pilots/specialist-v1.sql`, outside the migration sequence. It has only run in temporary databases. The original test branch remains intact.

### What runs by default

- Approving a normal brief uses the unmarked queue, normal run ID, existing worker, retry and synthesis paths. A duplicate ordinary approval still conflicts. Unmarked payloads omit both the specialist marker and the new source field. No new column or RPC is needed for a normal approval. Tests exercise the unmodified 0021 claim and relevant 0022 policies with no pilot schema.
- Deliberate shared changes remain. The approval route checks the active owner. The scoped GET retains member-visible shared status, with progress and decision data reserved for the originating owner. Assignment dependencies are written at insertion. Cap and model checks, conditional terminal writes and pinned review links apply to ordinary work too. A conversation with active work cannot be moved via PATCH.
- Enrollment requires an isolated Node test child, a nonproduction environment, no Vercel, the exact disposable workspace in `DOCK_TEST_SPECIALIST_ENROLL` and exact brief in `DOCK_TEST_SPECIALIST_BRIEF`. The brief must have a source conversation and one assignment. Dispatch separately requires the same workspace in `DOCK_TEST_SPECIALIST_DISPATCH`. The tests set these values internally. No client request or brief field selects them.
- Reservation compares the owner-visible snapshot including assignments, risk and budget under a conditional service-only update. The trigger validates the current owner membership and locks the source before commitment. The cap, enqueue, event and link remain separate writes. A committed reservation can be resumed after enrollment closes. This supports an interrupted link without enrolling another request.
- The pilot restricts authenticated creation, alteration and removal of protected runs and briefs. It rejects direct cost insertion against protected rows and moving an active source. The generic 0021 claim excludes marked or fenced work while retaining expiry recovery. An independent trigger blocks old direct lease updates from the brief runner, live stream and connector. The capable brief runner and tick use a service-only versioned claim. The live stream and connector never own marked leases in this slice.
- Before executing a marked run the new worker checks the persisted row, workspace, current owner membership, source, approved linkage, queue event, lease and attempt. It checks authority again before reserving dispatch. Missing proof holds the run. A later tick projects a terminal receipt with the same durable authorization even with both fixture controls removed. It never needs to resend the model request.
- Pre-installation 0022 allowed a synthetic member to insert a marker. The new worker held it with zero additional provider calls. The original worker cannot be trusted with those rows. The SQL installation refuses pre-existing markers. Investigate any such rows individually before installation. Never auto-adopt them or remove a marker to make a job claimable.

### Required before any activation

1. Separately authorize a database review and a staged rollout. Diff the current hosted claim against 0021, review role grants, membership, RLS and other pilots, and check every worker and direct lease writer. Rehearse backups and restore using a disposable production-equivalent schema. No SQL here should be run on production as part of a web deployment.
2. Keep enrollment closed. Quiesce old claimers and reconcile any active work. After approval, install the reviewed database guards before any enrollment. Verify the generic function ignores protected work, an old direct update fails, ordinary work progresses, member injection fails, and exactly one capable service client can claim. Verify hosted PostgREST schema reload.
3. Roll out capable workers with enrollment still closed. Verify the ability to repair interrupted terminal receipts, distribution of leases, cost visibility and pending work. A production configuration and release authorization would require a further reviewed change. Do not copy test controls into deployment settings.
4. Stop new enrollment first to drain. Keep version-aware workers and receipt repair running for legitimate in-flight work. On uncertain spend, stop dispatch too and inspect provider receipts. Keep database guards installed. Never replay a model to repair output.
5. Before reverting application binaries, reconcile every protected brief in approved or running state, every nonterminal protected task and every missing terminal receipt. Retain restrictive policies and claim exclusions for history. Reverting the old generic claim while marked work exists is unsafe. In disposable tests, discard the isolated cluster. Any future production schema removal needs an independent data-preserving migration and explicit authorization.

### Verification boundaries

Two independent HTTP clients raced a move against reservation in four trials. Exactly one operation committed each time. The tests also refused altered snapshots, old direct leases, member writes, missing owner membership, wrong attempts and changed worker input. They raced two capable claims, simulated a provider interruption, and repaired the third successful result with dispatch disabled. The new Work test reproduces stale Playbook focus trying to replace a pinned review. Chromium checked visible state and hit-tested controls with built CSS at 890, 1099, 1100 and 1440 desktop pixels in a component fixture.

The local schema includes selected real migrations and policies with minimal parent tables. This does not establish full hosted parity or constrain unrelated legacy member writes. A service-role client remains trusted. No transaction spans a provider call. Authorization can change after the final check. Final billing, identity across real deployments, direct external effects and physical Mac behavior remain unverified.

## Founder path in the fixture

Open a Chief conversation within a project. Stage one specialist brief. Read the goal and budget. Approve once. Chief shows progress, then the result, with a direct route into Work and a route back to the conversation. For a valid standalone HTML answer, open the saved v1 in the existing artifact viewer. A plain answer remains a conversation result. An interrupted approval can be resumed from the card.

| Reproduction | Change | Evidence |
|---|---|---|
| Failure between queue insertion and payload update could leave a proposed brief with runnable work. | Insert complete step, dependencies, source and budget together. Check the active owner and project. Reserve before checking the cap. After the decision, retry against one scoped run ID and compare the execution payload. | chief-approval.test.mjs races clients, injects five faults, checks tampered binding, cancellation, member, scope and cap, then finishes a run before its link is repaired. |
| A superseded worker wrote a completion event even though the database rejected completion. | Require a successful conditional write before projecting terminal state or notifying. Specialist claims and debits check the attempt and live lease. | specialist.test.mjs checks zero terminal events and notifications for the stale completion. |
| Terminal data could outlive the write to Chief. HTML delivery could pick a different project thread. | Project from the stored terminal run into the originating brief and conversation. Use stable terminal event, ledger, result and artifact identities. Settle last. A later tick repairs linked, unsettled rows. | chief-result.test.mjs injects interrupted writes, races repair, checks moved scope and rejects unrelated runs. The integrated test blocks the ledger after completion. |
| Moving the conversation while work was queued returned 200 and broke the project binding. | PATCH checks for approved or running work in the source project, returning 409. | specialist.test.mjs covers the blocked move. chief.test.mjs retains ordinary moves and artifact isolation. |
| Opening an older brief outside Work’s recent list could show an unrelated actionable proposal. | Use the existing scoped review query for exact links. Surface unavailable state. Refresh on focus and keep last known status on transient errors. | check-chief-receipts.mjs covers pinned and missing items, return navigation, interrupted approval, offline state, cancellation, metering and review links. |

## Three consecutive one-assignment runs

The fixture stages via createBriefs, reads via Chief detail and uses the real approval POST, progress GET, queue, normal worker and artifact GET over disposable PostgreSQL and local PostgREST. The approval callback is captured and invoked explicitly. The provider returns scripted text. The fixture substitutes authentication, connected tools, knowledge sync and notifications. It exercises the actual Beacon guide with empty history and analyzes persisted event evidence. These ordinary jobs did not require cross-model critique. Completion carries no independent verification badge or learned win.

| Request | Worker lane | Receipt in conversation B |
|---|---|---|
| Compare Fir and Oak on 1 March 2026 | Post-response runner | Contact-log memo with 14 and 13 days |
| Build weighted forecast | Queue tick | HTML v1 with Fir 100, Oak 400, Elm 20 and total 520 |
| Draft an unsent Fir follow-up | Runner and tick racing | HTML v1 after blocked ledger insert, fresh client and repeated ticks |

Each case checks one run, one attempt, one primary model call, one terminal event, one cost-bearing ledger entry, one result and one notification callback. The replay POST is a test of a lost response and schedules no additional work. Each provider fixture reports 3 US cents. No money moved. A is the same project's central thread and receives zero messages. No manual resubmission is required to recover the post-terminal failure. These checks measure delivery of supplied answers, not model quality.

## Reproduce

Use Node 24, the repository dependencies including scripts/agency and scripts/builder-adapter, a local PostgREST binary, disposable PostgreSQL, and desktop Chromium. Keep real service and inference credentials unset. The RPC suite separately uses its pinned offline SDK archive. Run in Bash from the repository root.

```sh
export POSTGREST_BIN=/absolute/path/to/postgrest
export NANOCODE_ARCHIVE=/absolute/path/to/pinned-sdk.tgz
export CHROME_PATH=/absolute/path/to/chromium
node --test --test-concurrency=2 scripts/builder-adapter/{chief,chief-stream,chief-approval,chief-result,specialist,rpc}.test.mjs
node --test test/{brief*,chief-*,run-*,swarm-*,task-runs,decisions,beacon*,critic-gate,specialist-craft}.test.mjs
node scripts/agency/build.mjs
node_modules/.bin/next build
CHECK_LAYOUT=1 node scripts/check-chief-receipts.mjs
node_modules/.bin/tsc --noEmit --incremental false
```

## Remaining release gates

- Review the changed retry policy. A worker lost before dispatch can be reclaimed. A unique dispatch reservation prevents another automatic primary call after an uncertain dispatch. Recovery fails closed even if the first worker crashed immediately before sending. The primary SDK request disables automatic retries. A deliberate new job requires owner review. No guarantee covers third-party effects, final billing, multi-step tools or provider-side retry.
- Empty output fails. Missing telemetry stays unknown. A conservative queue debit can still appear in the ledger. Run events, charges and results are separate HTTP writes. Interrupted metering needs reconciliation with provider evidence. The fixture does not prove exactly-once billing.
- Review transaction and RLS boundaries before rollout. The scoped SQL guard is a local candidate. Confirm hosted policies and transaction boundaries independently. After authorization and before link persistence, an authorized run can finish. The same owner must resume the approval to repair that link. Recovery of linked results requires a later tick. Monitor oldest pending receipts and failures before increasing volume. Repair does not resend a missing external notification.
- Multi-assignment swarms retain their existing cancellation and synthesis rules. Automatic redundant synthesis is skipped for a new single specialist except Weekly. Forced synthesis remains available. No new runtime, approval store, migration or pilot activation.
- Validate signed-in web, hosted database parity and native Mac separately. The desktop browser fixtures use synthetic sessions. No live sign-in, inference, external delivery or Mac release was performed.
- Rollback before publication is to discard this branch. For any future rollout, drain outstanding specialist runs and repair pending receipts before reverting the application. Earlier workers do not understand the new payload marker.
