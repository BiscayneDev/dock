// Pure planning rules for durable brief execution.
// Run: node --test test/brief-runner.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MAX_RUNS_PER_WAVE,
  allTerminal,
  dependencyIdsFromPayload,
  isPendingStatus,
  planReadyRuns,
  referencedRunIds,
  runnerRunFromRow,
} from "../lib/brief-runner-rules.ts"

const run = (id, status = "queued", dependsOnRunIds = null) => ({ id, status, dependsOnRunIds })

test("planner: cap is 4 runs per wave", () => {
  assert.equal(MAX_RUNS_PER_WAVE, 4)
})

test("planner: a run with no dependsOnRunIds is ready", () => {
  assert.deepEqual(planReadyRuns([run("a"), run("b")], {}, 4), ["a", "b"])
})

test("planner: missing dependsOnRunIds key parses to null (still ready)", () => {
  assert.equal(dependencyIdsFromPayload({ prompt: "x" }), null)
  assert.equal(dependencyIdsFromPayload(undefined), null)
  assert.equal(dependencyIdsFromPayload({ dependsOnRunIds: [] }), null)
  assert.deepEqual(dependencyIdsFromPayload({ dependsOnRunIds: ["r1", 7, " "] }), ["r1"])
  const mapped = runnerRunFromRow({ id: "a", status: "queued", payload: { prompt: "x" } })
  assert.deepEqual(mapped, { id: "a", status: "queued", dependsOnRunIds: null })
})

test("planner: a run is ready only when every dependency succeeded", () => {
  const runs = [run("a", "queued", ["dep1"]), run("b", "queued", ["dep1", "dep2"])]
  assert.deepEqual(planReadyRuns(runs, { dep1: "succeeded" }, 4), ["a"])
  assert.deepEqual(planReadyRuns(runs, { dep1: "succeeded", dep2: "succeeded" }, 4), ["a", "b"])
})

test("planner: a dependency that failed, is missing, or is still pending blocks the run", () => {
  const runs = [run("a", "queued", ["dep1"])]
  assert.deepEqual(planReadyRuns(runs, { dep1: "failed" }, 4), [])
  assert.deepEqual(planReadyRuns(runs, {}, 4), [])
  assert.deepEqual(planReadyRuns(runs, { dep1: "running" }, 4), [])
})

test("planner: only queued runs are claimable, and at most `limit` per wave", () => {
  const runs = [
    run("a"),
    run("leased-run", "leased"),
    run("b"),
    run("running-run", "running"),
    run("c", "queued", ["dep"]),
    run("d"),
    run("e"),
  ]
  assert.deepEqual(planReadyRuns(runs, { dep: "succeeded" }, 4), ["a", "b", "c", "d"])
  assert.deepEqual(planReadyRuns(runs, { dep: "succeeded" }, 2), ["a", "b"])
  assert.deepEqual(planReadyRuns(runs, { dep: "succeeded" }, 0), [])
})

test("planner: referencedRunIds collects distinct dependency ids", () => {
  const runs = [run("a", "queued", ["dep1", "dep2"]), run("b", "queued", ["dep2"]), run("c")]
  assert.deepEqual(referencedRunIds(runs).sort(), ["dep1", "dep2"])
})

test("terminal: only succeeded/failed/cancelled/awaiting_approval count as terminal", () => {
  assert.equal(isPendingStatus("queued"), true)
  assert.equal(isPendingStatus("leased"), true)
  assert.equal(isPendingStatus("running"), true)
  assert.equal(isPendingStatus("succeeded"), false)
  assert.equal(isPendingStatus("failed"), false)
  assert.equal(isPendingStatus("cancelled"), false)
  assert.equal(isPendingStatus("awaiting_approval"), false)

  assert.equal(allTerminal([run("a", "succeeded"), run("b", "failed")]), true)
  assert.equal(allTerminal([]), true)
  assert.equal(allTerminal([run("a", "succeeded"), run("b", "queued")]), false)
  assert.equal(allTerminal([run("a", "leased")]), false)
  assert.equal(allTerminal([run("a", "running")]), false)
})
