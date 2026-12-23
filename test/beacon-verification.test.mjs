import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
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
    { signals: { critic: { verdict: "unavailable" } } },
    { signals: { action: "request_changes" } },
  ]) {
    assert.equal(read(changes).proof, undefined)
    assert.notEqual(read(changes).auto, "pass")
  }
})
