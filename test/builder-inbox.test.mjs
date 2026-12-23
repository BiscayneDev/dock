import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { build } from "../scripts/agency/node_modules/esbuild/lib/main.js"
import { toInboxItems } from "../lib/inbox-query.ts"
import { fixture } from "../lib/factory/benchmark.ts"

process.env.NODE_ENV = "test"
process.env.DOCK_BUILDER_REPLAY = "1"
// Bundle actual Next handler and worker together. Stub unrelated adapters and the session.
// Any unexpected model/tool call fails locally. No service client is constructed.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { enqueueRun, decideApproval } from "./lib/queue"
    export { executeQueuedRunById } from "./lib/worker"
    export { registerPilot } from "./lib/factory/pilot"
    export { PATCH } from "./app/api/decisions/[id]/route"
    export { setContext } from "@/lib/assistant-store"
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  plugins: [{ name: "offline", setup(builder) {
    builder.onResolve({ filter: /^(@\/lib\/|@supabase\/|ai$|@ai-sdk\/)/ }, ({ path }) => {
      if (/^@\/lib\/(queue|task-runs|agent-mode|critic-gate|decisions|factory\/worker)$/.test(path)) return
      return { path: "stub", namespace: "offline" }
    })
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: `
      let ctx
      module.exports = new Proxy({
        setContext: value => { ctx = value }, assistantContext: async () => ctx,
        isUuid: value => /^[0-9a-f-]{36}$/.test(value), adminClient: () => ctx.supabase,
        loadRunCritiqueForApproval: async () => ({ critique: null, loadError: false }),
        isGithubProposalArtifactRef: () => false, isCommerceProposalArtifactRef: () => false,
        connectorApprovalParked: async () => {}, connectorRunFinished: async () => {}
      }, { get(target, key) {
        if (key === "__esModule") return true
        return target[key] ?? (() => { throw Error("Unexpected adapter " + String(key)) })
      } })
    ` }))
  } }],
})
const mod = { exports: {} }
new Function("module", "require", bundle.outputFiles[0].text)(mod, createRequire(import.meta.url))
const api = mod.exports

function memory() {
  const tables = { task_runs: [], task_run_events: [], decisions: [], decision_verdicts: [] }
  return { tables, from(name) {
    const filters = []
    const rows = tables[name]
    let insert, update, single = false
    return {
      insert(value) { insert = value; return this },
      update(value) { update = value; return this },
      select() { return this },
      single() { single = true; return this },
      maybeSingle() { single = true; return this },
      order() { return this },
      limit() { return this },
      eq(k, v) { filters.push(row => row[k] === v); return this },
      gt(k, v) { filters.push(row => row[k] > v); return this },
      in(k, v) { filters.push(row => v.includes(row[k])); return this },
      then(resolve) {
        let found = rows.filter(row => filters.every(f => f(row)))
        if (insert) {
          const row = { id: randomUUID(), created_at: new Date().toISOString(),
            ...(name === "task_runs" ? { attempts: 0, max_attempts: 3, spent_cents: 0 } : {}), ...structuredClone(insert) }
          rows.push(row)
          found = [row]
        }
        if (update) for (const row of found) Object.assign(row, structuredClone(update))
        resolve({ data: structuredClone(single ? found[0] ?? null : found), error: single && found.length > 1 })
      },
    }
  } }
}

async function setup({ budget = 10, reviewer = true } = {}) {
  const db = memory()
  const { task_runs: runs, task_run_events: events, decisions, decision_verdicts: verdicts } = db.tables
  const sample = fixture("mock-v2", 0)
  const ctx = { userId: randomUUID(), workspaceId: randomUUID(), supabase: db }
  api.setContext(ctx)
  const calls = []
  const adapter = {
    owner: ctx.userId, workspace: ctx.workspaceId, prompt: sample.receipts[0].evidence,
    snapshot: sample.scope.initialCommit, capabilities: [...sample.scope.capabilities],
    estimate: stage => stage === "build" ? 2 : 0,
    perform(stage, revision) {
      calls.push(stage)
      assert.ok(!["approval", "consent"].includes(stage))
      const matches = sample.receipts.filter(r => r.stage === stage)
      const { evidence, model, checks, critique } = matches[Math.min(revision, matches.length - 1)]
      return { evidence, model, checks, critique: reviewer ? critique : null, cents: this.estimate(stage) }
    },
  }
  api.registerPilot(db, adapter)
  const run = await api.enqueueRun(db, { ownerId: ctx.userId, workspaceId: ctx.workspaceId, agentKey: "builder",
    target: "cloud", prompt: adapter.prompt, budgetCents: budget, builderPilot: true })
  const tick = () => api.executeQueuedRunById(db, run.id)
  const patch = (decision, override = {}) => api.PATCH(new Request("http://localhost/api/decisions/" + decision.id,
    { method: "PATCH", body: JSON.stringify({ verdict: "approve", artifactHash: toInboxItems({ decisions: [decision] })[0].artifactHash, ...override }) }),
    { params: Promise.resolve({ id: decision.id }) })
  assert.equal(await tick(), "awaiting_approval")
  return { db, ctx, row: runs[0], events, decisions, verdicts, adapter, calls, tick, patch }
}

test("queue → worker → Inbox twice → preview, one claim per gate, one revision", async () => {
  const { row, events, decisions, verdicts, calls, tick, patch } = await setup()
  assert.deepEqual(calls, ["request", "spec"])
  assert.equal(await tick(), "not_queued_cloud")
  const responses = await Promise.all([patch(decisions[0]), patch(decisions[0])])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  const claims = await Promise.all([tick(), tick()])
  assert.equal(claims.filter(x => x === "awaiting_approval").length, 1)
  assert.equal(row.spent_cents, 4)
  const pending = toInboxItems({ decisions }).filter(item => item.needsHuman)
  assert.deepEqual(pending.map(item => [item.title, item.runId]), [["Approve local preview", row.id]])
  assert.equal(decisions.length, 2)
  assert.notEqual(decisions[0].artifact_hash, decisions[1].artifact_hash)
  assert.equal((await patch(decisions[0])).status, 409)
  assert.equal((await patch(decisions[1], { artifactHash: decisions[0].artifact_hash })).status, 409)
  assert.equal((await patch(decisions[1])).status, 200)
  assert.equal(await tick(), "succeeded")
  assert.equal(await tick(), "not_queued_cloud")
  assert.equal(row.status, "succeeded")
  assert.equal(verdicts.length, 2)
  assert.equal(calls.filter(s => s === "stage").length, 1)
  assert.equal(events.filter(e => e.kind === "builder_step").length, 10)
})

test("reject missing or stale hashes, wrong owner/workspace, expired card and unbound approval", async () => {
  const { ctx, db, row, patch, decisions, verdicts } = await setup()
  const card = decisions[0]
  for (const artifactHash of [null, "wrong"]) assert.equal((await patch(card, { artifactHash })).status, 409)
  for (const key of ["workspaceId", "userId"]) {
    api.setContext({ ...ctx, [key]: randomUUID() })
    assert.equal((await patch(card)).status, 409)
  }
  api.setContext(ctx)
  assert.equal((await api.decideApproval(db, row.id, "approve", ctx.userId)).ok, false)
  card.expires_at = "2000-01-01T00:00:00Z"
  assert.equal((await patch(card)).status, 410)
  assert.equal(row.status, "awaiting_approval")
  assert.equal(verdicts.length, 0)
})

test("changed source, revoked grants and changed evidence cannot consume an approval", async () => {
  for (const change of [s => s.adapter.snapshot = "a".repeat(40), s => s.adapter.capabilities.pop(),
    s => s.events.find(e => e.kind === "builder_step").data.evidence = "edited",
    s => s.row.workspace_id = randomUUID(), s => s.row.budget_cents++]) {
    const s = await setup()
    change(s)
    assert.equal((await s.patch(s.decisions[0])).status, 409)
    assert.equal(s.verdicts.length, 0)
  }
})

test("insufficient budget and unavailable reviewer stop before preview", async () => {
  for (const opts of [{ budget: 1 }, { reviewer: false }]) {
    const s = await setup(opts)
    assert.equal((await s.patch(s.decisions[0])).status, 200)
    assert.match(await s.tick(), /failed:(budget|independent review)/)
    assert.equal(s.row.spent_cents, opts.budget ? 0 : 2)
    assert.equal(s.decisions.length, 1)
    assert.ok(!s.calls.includes("stage"))
  }
})

test("repeated receipts are idempotent, conflicting receipts and forged grants fail closed", async () => {
  for (const mode of ["retry", "conflict", "forged", "missing ledger"]) {
    const s = await setup()
    if (mode === "forged") {
      s.events.push({ ...s.events.at(-1), kind: "approval_granted" })
      s.row.status = "queued"
    } else {
      assert.equal((await s.patch(s.decisions[0])).status, 200)
      const copy = structuredClone(s.events.find(e => e.kind === "builder_step"))
      if (mode === "conflict") copy.data.evidence = "changed"
      if (mode === "missing ledger") s.verdicts.pop()
      s.events.push(copy)
    }
    await s.tick()
    assert.equal(s.row.status, mode === "retry" ? "awaiting_approval" : "failed")
    assert.equal(s.calls.filter(x => x === "request").length, 1)
  }
})

test("owner rejection cancels, with no further work", async () => {
  const s = await setup()
  const response = await s.patch(s.decisions[0], { verdict: "request_changes", reason: "Revise the spec" })
  assert.equal(response.status, 200)
  assert.equal(s.row.status, "cancelled")
  assert.equal(s.verdicts[0].reason, "Revise the spec")
  assert.equal(await s.tick(), "not_queued_cloud")
})

test("disabled pilot and missing enrollment cannot fall through into normal work", async () => {
  for (const change of [s => delete s.row.payload.builderPilot, s => s.row.attempts = 3,
    () => process.env.DOCK_BUILDER_REPLAY = "0"]) {
    const s = await setup()
    assert.equal((await s.patch(s.decisions[0])).status, 200)
    change(s)
    try {
      await s.tick()
      assert.equal(s.row.status, "failed")
      assert.deepEqual(s.calls, ["request", "spec"])
    } finally {
      process.env.DOCK_BUILDER_REPLAY = "1"
    }
  }
})
