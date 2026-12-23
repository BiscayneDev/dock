import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import test from "node:test"
import { bind, definition, replay } from "../lib/factory/blueprint.ts"
import { benchmark, economics, fixture } from "../lib/factory/benchmark.ts"

test("closed contract rejects unsupported fields, bypasses, privilege changes and ceiling changes", () => {
  for (const mutate of [
    r => r.import = "remote", r => r.stages.stage.command = "push", r => r.stages.spec.next = "build",
    r => r.stages.build.next = "request", r => r.stages.review.worker = "builder",
    r => r.stages.verify.output = "pass", r => r.stages.stage.capability = "merge",
    r => r.maxSteps++, r => r.budgetCents++, r => r.maxRetries++, r => delete r.stages.approval,
  ]) {
    const recipe = definition()
    mutate(recipe)
    assert.throws(() => definition(recipe), /Unsupported/)
  }
})

test("pinned, tenant-scoped receipts reject rebinding, extra or missing grants and stale evidence", () => {
  const { scope, receipts } = fixture("mock-v2", 0)
  assert.ok(Object.isFrozen(scope) && Object.isFrozen(scope.capabilities))
  for (const patch of [{ workspace: "other" }, { owner: "other" }, { run: "other" }, { initialCommit: "f".repeat(40) }])
    assert.throws(() => replay(bind({ ...scope, ...patch }), receipts), /Foreign/)
  for (const patch of [{ capabilities: [] }, { capabilities: [...scope.capabilities, "push"] },
    { initialCommit: "main" }, { budgetCents: 101 }, { budgetCents: NaN }])
    assert.throws(() => bind({ ...scope, ...patch }), /Invalid/)
  assert.throws(() => replay({ ...scope, hash: "changed" }, receipts), /binding/)
  assert.throws(() => replay(scope, receipts.filter(r => r.stage !== "approval")), /Stale/)
  assert.throws(() => replay(scope, [{ ...receipts[0], evidence: "changed" }, ...receipts.slice(1)]), /Stale/)
})

test("restart from every prefix, duplicate delivery and conflicting or terminal writes", () => {
  const { scope, receipts, state } = fixture("mock-v2", 0)
  assert.equal(state.status, "staged")
  assert.equal(state.retries, 1)
  for (let i = 0; i < receipts.length; i++) {
    const prefix = receipts.slice(0, i)
    assert.notEqual(replay(scope, prefix).status, "staged")
    assert.deepEqual(replay(scope, [...prefix, ...receipts]), state)
  }
  assert.throws(() => replay(scope, [...receipts, { ...receipts[0], cents: 1 }]), /Conflicting/)
  assert.throws(() => replay(scope, [...receipts, { ...receipts[0], id: "new" }]), /Stale/)
})

function change(stage, patch) {
  const { scope, receipts } = fixture("mock-v2", 0)
  const i = receipts.findLastIndex(r => r.stage === stage)
  return replay(scope, [...receipts.slice(0, i), { ...receipts[i], ...patch }])
}

test("both owner gates fail closed even in single-user mode", () => {
  for (const stage of ["consent", "approval"])
    for (const patch of [{ actor: undefined }, { actor: "other" }, { evidence: "reject" }])
      assert.equal(change(stage, patch).status, "blocked")
})

test("unavailable or same-family critique and missing verification never pass", () => {
  const { receipts } = fixture("mock-v2", 0)
  const review = receipts.findLast(r => r.stage === "review")
  for (const critique of [null, {}, { ...review.critique, criticModel: "openai/mock-2" },
    { ...review.critique, authorModel: "openai/other" }, { ...review.critique, criticModel: null }])
    assert.equal(change("review", { critique }).status, "unverified")
  for (const checks of [[], [true], undefined, Array(6)])
    assert.equal(change("verify", { checks }).status, "unverified")
  assert.throws(() => change("verify", { worker: "builder" }), /Invalid output/)
})

test("budget and retry limits stop progression", () => {
  for (const cents of [-1, 0.5, 100, 101, NaN]) assert.equal(change("request", { cents }).status, "blocked")
  assert.equal(fixture("mock-v1", 0).state.reason, "revision limit")
})

test("failed attempts count towards cost, unknowns and zero successes never become free", () => {
  const win = { verified: true, cost: { kind: "metered", cents: 20 } }
  const loss = { verified: false, cost: { kind: "estimated", cents: 12 } }
  assert.equal(economics([win, loss]).centsPerVerified, 32)
  assert.equal(economics([loss]).centsPerVerified, null)
  assert.equal(economics([win, { verified: false, cost: { kind: "unknown" } }]).totalCents, null)
})

test("offline CLI is opt-in and compares identical frozen cases including holdout", () => {
  const run = flag => spawnSync(process.execPath, ["bin/shipyard.js", "runs", "benchmark"],
    { env: { DOCK_BUILDER_REPLAY: flag }, encoding: "utf8" })
  assert.equal(run("0").status, 1)
  const enabled = run("1")
  assert.equal(enabled.status, 0, enabled.stderr)
  const report = JSON.parse(enabled.stdout)
  assert.equal(report.synthetic, true)
  assert.equal(report.snapshot, benchmark().snapshot)
  assert.equal(report.snapshot, "ed87af5116da49d52679fbb063b73686508a959ae6537752c50531145a07acae")
  assert.equal(report.nanocode, "missing")
  assert.match(report.proposal, /Owner review/)
  assert.deepEqual(report.comparisons.map(r => r.successes), [0, 2])
  for (const row of report.comparisons) {
    assert.equal(row.centsPerVerified, null)
    assert.deepEqual(row.runs.map(r => r.split), ["baseline", "holdout"])
    assert.equal(row.beacon.length, 2)
    for (const r of row.runs) {
      assert.deepEqual(r.rounds[0].failed, [])
      assert.deepEqual(r.rounds.map(round => round.assertions.length), [4, 6])
      assert.equal(r.scope.hash, "17912325e094bbed1d37384fbead9cd5ad703ded63706fc1faedd828319423c2")
      assert.equal(r.scope.initialCommit, report.snapshot.slice(0, 40))
      assert.equal(r.failures.includes("14-day boundary"), !r.verified)
      assert.ok(r.elapsedMs >= 0)
    }
  }
})

test("reordered JSON receipts survive persistence and preserve deterministic evidence", () => {
  const { scope, receipts, state } = fixture("mock-v2", 1)
  assert.deepEqual(replay(scope, receipts.map(r => Object.fromEntries(Object.entries(r).reverse()))), state)
  assert.deepEqual(fixture("mock-v2", 1).receipts, receipts)
})
