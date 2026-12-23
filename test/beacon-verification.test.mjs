import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { guide, regressionSkill } from "../lib/beacon.ts"
import { dashboard, verifiedProofs } from "../lib/beacon-dashboard.ts"

const checks = {
  repo: "org/app",
  base: "a".repeat(40),
  fix: "b".repeat(40),
  fn: "compute",
  scenario: "test/repro.mjs",
  summary: "Fix total rounding.",
  toolVersion: "2.0.0",
  before: { exit: 1, traced: true },
  after: { exit: 0, traced: true },
  scenarioHash: "c".repeat(64),
  patchHash: "d".repeat(64),
}
const outputHash = createHash("sha256").update("patch").digest("hex")
const event = {
  run_id: "1",
  task_runs: { actor_ref: "builder", output: "patch" },
  data: { tokenId: "ci", outputHash, checks },
}
const row = {
  id: "1",
  agent: "builder",
  surface: "Work",
  status: "succeeded",
  at_time: new Date().toISOString(),
  events: [],
}
const read = (changes = {}) =>
  dashboard([{ ...row, ...changes }], "ws", "owner", verifiedProofs([event])).observations[0]

test("Beacon verifies only the matching output and exposes a minimal receipt", () => {
  const result = read()
  assert.equal(result.auto, "pass")
  assert.equal(result.proof.fn, "compute")
  assert.equal(result.proof.patchHash, undefined)
  for (const overrides of [
    { tokenId: "builder" },
    { outputHash: "stale" },
    { checks: { ...checks, raw: "secret" } },
    { checks: { ...checks, after: { exit: 0, traced: false } } },
    { checks: { ...checks, scenario: "../repro.mjs" } },
  ]) {
    assert.equal(verifiedProofs([{ ...event, data: { ...event.data, ...overrides } }, event]).size, 0)
  }
})
test("A regression check cannot overrule a blocker or leak into another surface", () => {
  for (const changes of [
    { agent: "chief" },
    { surface: "Tinker" },
    { negative: true },
    { status: "failed" },
    { signals: { missing: true } },
    { signals: { action: "request_changes" } },
  ]) {
    assert.equal(read(changes).proof, undefined)
    assert.notEqual(read(changes).auto, "pass")
  }
})

const cloud = {
  ...event,
  run_id: "2",
  data: {
    ...event.data,
    tokenId: "cloud:pinpoint",
    checks: { ...checks, repo: "org/other", fix: "e".repeat(40), patchHash: "f".repeat(64) },
  },
}
const skillKey = "Skill/" + regressionSkill
const skill = (report) => report.lessons.find((lesson) => lesson.name === regressionSkill)
const first = { ...row, events: [{ kind: "tool_call", data: { tool: "github_read_file" } }] }
const second = { ...first, id: "2" }
const buildReport = (receipts, rows = [first, second]) =>
  dashboard(rows, "ws", "owner", verifiedProofs(receipts))

test("Builder learns only after independent verification in two repositories", () => {
  const proof = buildReport([event, cloud])
  assert.equal(skill(proof).wins, 2)
  assert.equal(skill(proof).uses, 2)
  assert.match(skill(proof).advice, /Pinpoint/)
  assert.equal(proof.lessons.find(s => s.name === "github_read_file").wins, 0)
  assert.equal(proof.observations[1].proof.repo, "org/other")
  for (const prompt of ["Fix the citation parser", "Debug a failing build", "Investigate a regression"]) {
    const guidance = guide(proof.lessons, "builder", prompt)
    assert.deepEqual(guidance.snapshot().applied, [])
    assert.match(guidance.correction(), /focused failing test.*Isolate.*same scenario.*Pinpoint/)
    assert.deepEqual(guidance.snapshot().applied, [skillKey])
    assert.deepEqual(guidance.snapshot().used, [])
    assert.ok(!guidance.prefer.includes(regressionSkill))
  }
  assert.equal(guide(proof.lessons, "chief", "Fix the bug").correction(), "")
  assert.equal(guide(proof.lessons, "builder", "Summarize the roadmap").correction(), "")
  const sameRepo = { ...cloud, data: { ...cloud.data, checks: { ...cloud.data.checks, repo: "Org/APP" } } }
  for (const report of [
    buildReport([event]),
    buildReport([event, sameRepo]),
    buildReport([event, { ...cloud, data: { ...cloud.data, outputHash: "stale" } }]),
    buildReport([event, cloud], [first, { ...second, signals: { duplicate: true } }]),
    buildReport([event, cloud], [first, { ...second, signals: { action: "request_changes" } }]),
  ]) {
    assert.equal(skill(report).wins, 1)
    assert.match(skill(report).advice, /another repository/)
    assert.equal(guide(report.lessons, "builder", "Fix regression").correction(), "")
  }
})

test("guidance coexists with proposal safeguards and its delivery never earns a verification", () => {
  const missing = { ...row, id: "3", status: "failed", signals: { missing: true } }
  const report = buildReport([event, cloud], [first, second, missing])
  const guidance = guide(report.lessons, "builder", "Fix the parser")
  const message = guidance.correction(true)
  assert.match(message, /proposal was staged/)
  assert.match(message, /Pinpoint/)
  guidance.correction(true)
  const applied = { kind: "beacon", data: guidance.snapshot() }
  const forged = { kind: "beacon", data: { used: [{ kind: "Skill", name: regressionSkill }] } }
  const later = { ...row, id: "4", events: [applied, applied, forged], signals: { action: "approve", published: true } }
  const refreshed = buildReport([event, cloud], [later, first, second, missing])
  assert.equal(skill(refreshed).applied, 1)
  assert.equal(skill(refreshed).uses, 2)
  assert.equal(skill(refreshed).wins, 2)
  assert.ok(refreshed.recent[0].applied.includes(regressionSkill))
  assert.equal(skill(buildReport([], [later])), undefined)
})

test("The latest cloud verification state takes precedence over approval or a passing critique", () => {
  const signals = {
    action: "approve",
    published: true,
    critic: { verdict: "pass", p0: [], p1: [], summary: "No blockers", revised: false },
  }
  const approved = { ...first, signals }
  for (const [kind, reason, expected] of [
    ["pinpoint_request", undefined, "unknown"],
    ["pinpoint_unverified", "missing_scenario", "unknown"],
    ["pinpoint_unverified", "invalid_commits", "unknown"],
    ["pinpoint_unverified", "expected_assertion_missing", "unknown"],
    ["pinpoint_unverified", "sandbox_unavailable", "unknown"],
    ["pinpoint_unverified", "after_failed", "fail"],
    ["builder_verification", undefined, "unknown"],
  ]) {
    const state = { ...event, kind, data: { reason } }
    const report = buildReport([state, event], [approved])
    assert.equal(report.observations[0].auto, expected)
    assert.equal(report.observations[0].check, "Pinpoint regression")
    assert.equal(report.observations[0].proof, undefined)
    assert.equal(report.lessons[0].wins, 0)
    if (expected === "fail") assert.equal(skill(report).wins, 0)
    else assert.equal(skill(report), undefined)
    const blocker = buildReport([state], [{ ...approved, signals: { missing: true } }]).observations[0]
    assert.equal(blocker.auto, "fail")
    assert.equal(blocker.check, "Delivery")
    const updated = buildReport([{ ...cloud, run_id: first.id }, state], [approved]).observations[0]
    assert.equal(updated.auto, "pass")
    assert.equal(updated.proof.source, "cloud")
  }
  assert.equal(buildReport([event], [first]).observations[0].proof.source, "workspace")
})

test("An unavailable critic leaves the PR ungraded while the narrow regression skill learns", () => {
  const signals = { critic: { verdict: "unavailable" }, staged: true, published: true, action: "approve" }
  const report = buildReport([event, cloud], [first, { ...second, signals }])
  const result = report.observations[1]
  assert.equal(result.auto, "unknown")
  assert.equal(result.critic, "unavailable")
  assert.equal(result.proof.source, "cloud")
  assert.match(result.reason, /this test only/)
  assert.equal(skill(report).wins, 2)
  assert.ok(report.lessons.filter(s => s.name !== regressionSkill).every(s => s.wins === 0))
  const hint = guide(report.lessons, "builder", "Follow-up task: fix a regression in source matching.")
  assert.match(hint.correction(true), /focused failing test.*same scenario.*Pinpoint/)
  assert.deepEqual(hint.snapshot().applied, [skillKey])
})

test("A failing rerun lowers confidence while missing evidence never increases it", () => {
  const failure = { run_id: "3", kind: "pinpoint_unverified", data: { reason: "after_failed" } }
  const missing = { run_id: "4", kind: "pinpoint_unverified", data: { reason: "missing_scenario" } }
  const rows = [first, second, { ...row, id: "3" }, { ...row, id: "4" }]
  const report = buildReport([event, cloud, failure, failure, missing], rows)
  assert.equal(skill(report).wins, 2)
  assert.equal(skill(report).uses, 3)
  assert.match(skill(report).advice, /75%/)
  assert.equal(guide(report.lessons, "builder", "Fix a regression").correction(), "")
})

test("learned read-only test plans use the same Pinpoint contract as PRs, exactly once", () => {
  const prompt = "Fix a CSV parser regression"
  const fresh = guide([], "builder", prompt)
  assert.equal(fresh.correction(), "")
  const contract = fresh.correction(false, true)
  assert.match(contract, /@pinpoint .*\n\/\/ @sources/)
  assert.match(contract, /PINPOINT_REGRESSION/)
  assert.deepEqual(fresh.snapshot().applied, [])
  const learned = guide(buildReport([event, cloud]).lessons, "builder", prompt)
  for (const canStage of [true, false]) {
    assert.equal(learned.correction(false, canStage).split(contract).length, 2)
  }
})
