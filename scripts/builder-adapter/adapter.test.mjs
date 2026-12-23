import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { api } from "../../test/builder-harness.mjs"
import { benchmark, fixture, syntheticDraft } from "../../lib/factory/benchmark.ts"
import { loadSdk, driveBuilder, nanocodeBuilder } from "./runtime.mjs"
import { fakeHost } from "./fixture.mjs"
import { client, cluster, transaction } from "./postgres.mjs"

test("Builder adapter with isolated WASM and PostgreSQL", async t => {
  const root = mkdtempSync("/tmp/dock-adapter-")
  const sdk = await loadSdk(process.env.NANOCODE_ARCHIVE, root)
  const { db, connect } = await cluster(root, t)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sample = fixture("mock-v2", 0)
  const rows = benchmark().suite.cases[0].deals
  const owner = randomUUID(), other = randomUUID(), workspace = randomUUID()
  await db.query("insert into users(id) values($1),($2)", [owner,other])
  await db.query("insert into workspaces values($1,$2)", [workspace,owner])
  const supabase = client(db)
  const ctx = { userId: owner, workspaceId: workspace, supabase }
  api.setContext(ctx)
  const counters = []
  let priced = true
  const adapter = nanocodeBuilder(sdk, root, {
    owner, workspace, prompt: sample.receipts[0].evidence, snapshot: sample.scope.initialCommit,
    capabilities: sample.scope.capabilities,
    estimate: () => 0,
    buildPrompt: revision => sample.receipts[revision].evidence,
    perform(stage, revision) {
      const source = sample.receipts.filter(r => r.stage === stage)
      const { evidence, checks, critique } = source[Math.min(revision, source.length - 1)]
      if (stage === "review") return { evidence, cents: 0, critique: { ...critique,
        authorModel: "anthropic/claude-haiku-5-5", criticModel: "openai/mock-independent" } }
      return { evidence, checks, cents: 0 }
    },
  }, revision => {
    const host = fakeHost(JSON.stringify(syntheticDraft(Boolean(revision))), rows, priced)
    counters.push(host.counts)
    return host
  })
  api.registerPilot(supabase, adapter)
  const enqueue = budgetCents => api.enqueueRun(supabase, { builderPilot: true, ownerId: owner, workspaceId: workspace,
    projectId: null, agentId: null, agentKey: "builder", target: "cloud", model: null, prompt: adapter.prompt, budgetCents })
  const tick = run => api.executeQueuedRunById(supabase, run.id)
  const row = async run => (await db.query("select * from task_runs where id=$1", [run.id])).rows[0]
  const pending = async run => (await db.query("select * from decisions where requested_by_run=$1 and status='pending'", [run.id])).rows[0]
  const vote = (d, hash = d.artifact_hash) => api.PATCH(new Request("http://localhost/api/decisions/"+d.id, {
    method: "PATCH", body: JSON.stringify({ verdict: "approve", artifactHash: hash }),
  }), { params: Promise.resolve({ id: d.id }) })

  await t.test("reopen after submit, then replay the completed turn with original costs", async () => {
    const job = { binding: "fixture", previous: "receipt", snapshot: adapter.snapshot, prompt: adapter.prompt, remainingCents: 3 }
    const host = fakeHost("stable draft", rows)
    await assert.rejects(driveBuilder(sdk, root, job, { ...host, afterSubmit() { throw Error("interrupt") } }), /interrupt/)
    assert.equal(host.counts().requests, 0)
    const result = await driveBuilder(sdk, root, job, host)
    assert.equal(result.cents, 2)
    assert.equal(result.output, "stable draft")
    assert.deepEqual(await driveBuilder(sdk, root, job, host), result)
    assert.deepEqual(host.counts(), { requests: 2, reads: 1 })
  })

  await t.test("transaction rollback, stale gate, duplicate vote, crash retry and final preview", async () => {
    const run = await transaction(db, () => enqueue(8))
    assert.equal(await tick(run), "awaiting_approval")
    const spec = await pending(run)
    await assert.rejects(transaction(db, async () => {
      assert.equal((await vote(spec)).status, 200)
      throw Error("rollback")
    }), /rollback/)
    assert.equal((await pending(run)).id, spec.id)
    assert.equal((await row(run)).status, "awaiting_approval")
    const rival = client(await connect())
    api.registerPilot(rival, adapter)
    const first = vote(spec)
    api.setContext({ ...ctx, supabase: rival })
    const second = vote(spec)
    api.setContext(ctx)
    assert.deepEqual((await Promise.all([first, second])).map(r => r.status).sort(), [200,409])
    await assert.rejects(transaction(db, async () => {
      assert.equal(await tick(run), "awaiting_approval")
      throw Error("worker crash")
    }), /worker crash/)
    assert.equal((await row(run)).spent_cents, 0)
    assert.equal(await transaction(db, () => tick(run)), "awaiting_approval")
    assert.deepEqual(counters.map(fn => fn()), [{ requests: 2, reads: 1 }, { requests: 2, reads: 1 },
      { requests: 0, reads: 0 }, { requests: 0, reads: 0 }])
    const preview = await pending(run)
    assert.notEqual(preview.artifact_hash, spec.artifact_hash)
    assert.equal((await vote(preview, spec.artifact_hash)).status, 409)
    assert.equal((await vote(preview)).status, 200)
    assert.equal(await tick(run), "succeeded")
    assert.equal(await tick(run), "not_queued_cloud")
    assert.equal((await row(run)).spent_cents, 4)
    const steps = (await db.query("select data from task_run_events where run_id=$1 and kind='builder_step'", [run.id])).rows
    assert.equal(new Set(steps.map(s => s.data.id)).size, 10)
    assert.deepEqual(steps.filter(s => s.data.stage === "build").map(s => s.data.evidence).sort(),
      sample.receipts.filter(r => r.stage === "build").map(r => r.evidence).sort())
    assert.equal(steps.flatMap(s => s.data.meter ?? []).length, 4)
    const ledger = await db.query("select artifact_hash from decision_verdicts where workspace_id=$1", [workspace])
    assert.deepEqual(ledger.rows.map(v => v.artifact_hash).sort(), [spec.artifact_hash, preview.artifact_hash].sort())
  })

  await t.test("owner RLS, wrong tenant, service-only event writes and lease contention", async () => {
    const second = await connect()
    const run = await enqueue(6)
    await transaction(second, async () => {
      await second.query("set local role authenticated")
      await second.query("select set_config('fixture.uid',$1,true)", [other])
      for (const table of ["task_runs","task_run_events","decisions","decision_verdicts"])
        assert.equal((await second.query("select * from " + table)).rowCount, 0)
      await second.query("select set_config('fixture.uid',$1,true)", [owner])
      assert.equal((await second.query("select id from task_runs where id=$1", [run.id])).rowCount, 1)
      await assert.rejects(second.query("insert into task_run_events(run_id,kind) values ($1,'approval_granted')", [run.id]),
        error => error.code === "42501")
    })
    const claim = (c, id) => c.query("select id from claim_task_run($1,120)", [id])
    const leases = await Promise.all([claim(db, "one"), claim(second, "two")])
    assert.deepEqual(leases.flatMap(l => l.rows.map(r => r.id)), [run.id])
  })

  await t.test("wrong workspace and engine substitution leave the gate pending", async () => {
    const run = await enqueue(6)
    assert.equal(await tick(run), "awaiting_approval")
    const spec = await pending(run)
    api.setContext({ ...ctx, workspaceId: randomUUID() })
    assert.equal((await vote(spec)).status, 409)
    api.setContext(ctx)
    api.registerPilot(supabase, { ...adapter, engine: undefined })
    assert.equal((await vote(spec)).status, 409)
    api.registerPilot(supabase, adapter)
    assert.equal((await pending(run)).id, spec.id)
    assert.equal((await row(run)).spent_cents, 0)
  })

  await t.test("insufficient budget and unpriced response cannot reach preview", async () => {
    for (const budget of [1, 8]) {
      priced = false
      const run = await enqueue(budget)
      assert.equal(await tick(run), "awaiting_approval")
      assert.equal((await vote(await pending(run))).status, 200)
      assert.equal(await tick(run), budget === 1 ? "failed:budget" : "failed:unknown cost")
      assert.equal(await pending(run), undefined)
      assert.equal((await row(run)).status, "failed")
      if (budget === 8) {
        const result = await db.query("select data from task_run_events where run_id=$1 and kind='builder_unpriced'", [run.id])
        assert.equal(result.rows[0].data.meter[1].costUsd, null)
        assert.equal((await row(run)).spent_cents, 1)
      }
    }
  })
})
