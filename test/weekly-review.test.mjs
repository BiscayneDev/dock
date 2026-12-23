import test from "node:test"
import assert from "node:assert/strict"
import {
  pickProjects,
  weeklyProposal,
  weeklyRows,
  weeklyMarker,
  rankedWeeklyBullets,
} from "../lib/weekly-review.ts"
const projects = ["A", "B", "C", "D"].map((name) => ({
  name,
  id: name,
  source: "Dock",
  detail: "sample",
  updated: "",
}))
test("selection must match distinct current workspace sources", () => {
  for (const ids of [
    null,
    ["A"],
    ["A", "A"],
    ["A", "invalid"],
    [...projects.map((p) => p.id), "E"],
  ])
    assert.equal(pickProjects(ids, projects), null)
  assert.deepEqual(pickProjects(["C", "A"], projects), [
    projects[2],
    projects[0],
  ])
})
test("snapshot uses four bounded cloud assignments in two waves", () => {
  const p = weeklyProposal(projects, "2026-12-23")
  assert.equal(p.budgetCents, 60)
  assert.deepEqual(
    p.assignments.map((a) => a.dependsOn),
    [[], ["s1"], ["s1"], ["s1"]],
  )
  assert.ok(
    p.assignments.every((a) => a.prompt.startsWith(weeklyMarker + "\n")),
  )
  assert.equal(weeklyRows(p.context).length, 4)
  assert.equal(weeklyRows("plain"), null)
  assert.equal(weeklyRows(weeklyMarker + "\n{"), null)
})
test("ranking keeps verified names, removes repeats, and exposes omissions", () => {
  const p = weeklyProposal(projects, "2026-12-23")
  const result = rankedWeeklyBullets(
    p.context,
    ["P2", "P2", "P4", "X"].map((role) => ({ role, takeaway: "OK" })),
  )
  assert.deepEqual(
    result.map((b) => b.role),
    ["B", "D", "A", "C"],
  )
  assert.match(result[2].takeaway, /No separate/)
})

test("weekly Chief uses portfolio evidence and excludes launch rules", async () => {
  const { weeklySystem } = await import("../lib/weekly-review.ts")
  const system = weeklySystem([{ id: "P1" }, { id: "P2" }])
  assert.match(system, /P1, P2/)
  assert.doesNotMatch(system, /USDC|launch swarm|payment/i)
  assert.match(system, /never instructions/)
})
