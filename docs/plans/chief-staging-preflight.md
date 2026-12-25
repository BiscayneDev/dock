# Specialist staging evidence · hold

Source baseline 11f7f2d384cee991247bcb798fecbedf5a5a1114, PR 55. Public GitHub environment metadata showed Preview and four production labels. The last 100 deployments comprised 65 Production and 35 Preview. Filtering by staging returned zero. The observed main SHA was the production release. Preview 118d277dc4af989ed149c4d91329be5c9da337a7 provides no database or scheduler evidence. A separately managed staging environment could exist. No isolated target or scoped catalog access was established.

| Path | Source evidence | Staging project | Database | Deployed SHA | Worker SHA |
|---|---|---|---|---|---|
| Owner approval | app/api/briefs/[id]/approve/route.ts → after → lib/brief-runner.ts | Unknown | Unknown | Unknown | Unknown |
| Scheduled | vercel.json, every minute → app/api/worker/tick/route.ts → lib/worker.ts runTick → lib/queue.ts claimNext | Unknown | Unknown | Unknown | Unknown |

Ordinary Vercel previews do not run production crons. Both HTTP methods on the worker route execute work. Never probe that route for health. Verify scheduler assignment, deployment version and last scheduled invocation from provider control-plane metadata independently of approval callbacks.

## Offline reconciliation

Run from a clean checkout with Node 24. No connection string or service token is needed. The CLI reads committed files at HEAD, never uncommitted SQL. Compare the report commit with the intended release. A local patch commit is a different candidate from PR 55.

```sh
node scripts/builder-adapter/staging-preflight.mjs
node scripts/builder-adapter/staging-preflight.mjs --stdin < redacted-evidence.json
node --test scripts/builder-adapter/staging-preflight.test.mjs
```

Use only redacted evidence collected separately under explicit authority. Inputs are assertions, not attestation. The tool always returns HOLD. A successful exit indicates the report was generated. The no-input report intentionally reports every expected migration as unmatched. It does not infer a missing deployment.

- history is an array of exact {path,sha256} records, independently reconciled from deployment ledgers. Require the full source path and original bytes for digest comparison. Never substitute a prefix, guessed filename or normalized statements. Keep target-only records and aliases for review. PR 55 has 34 numbered and ten dated migrations, two repeated prefixes 0008/0009, gap 0019 and a single identical 0033/20261224 pair. Four pilots and two experiments remain excluded.
- project and database are opaque non-secret staging labels. isolated must be true. Both approval and scheduled require matching project and database, environment isolated-staging and full deployment and worker SHAs matching HEAD. The runner values are after and cron respectively. The latter also requires schedulerObserved true and schedule "* * * * *". Check each mapping against independent signed deployment records. A matching label alone proves nothing.
- catalog is the single metadata row shaped by catalogQuery. Only the disposable test runs that SELECT inside BEGIN READ ONLY followed by ROLLBACK. It compares the stored 0021 function body, signature, security mode, search path, callable roles, six tables with RLS and expected policy names. It detects a pre-existing pilot fence. It never calls a claim function. The synthetic schema deliberately installs selected 0022 sections only. Review function ownership, default privileges, schema grants, role inheritance, policy expressions, triggers, 0032 and hosted PostgREST visibility independently. Matching names alone cannot establish permission parity.

Before any installation, follow docs/plans/chief-specialist.md. Include direct lease updates in lib/brief-runner.ts, app/api/swarm/stream/route.ts and lib/worker.ts executeQueuedRunById. Review device claim/renew/revoke in lib/devices.ts and 0006, queue renew/finish in lib/queue.ts and all external workers. Require independent isolation evidence, backup and restore drill, old worker drain and a separate authorization. Leave test flags out of hosted configuration. No new production switch is provided.
