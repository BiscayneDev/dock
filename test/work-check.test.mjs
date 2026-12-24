import test from "node:test"
import assert from "node:assert/strict"
import { checkLabel, needsInspection } from "../lib/work-check.ts"

test("Work separates execution from conclusions and flags only actionable results", () => {
  for (const [status, conclusion, expected, attention = false] of [
    ["queued", null, "Queued"], ["waiting", null, "Waiting"],
    ["in_progress", "failure", "Running"], ["completed", "success", "Passed"],
    ["completed", "cancelled", "Cancelled"], ["completed", "failure", "Failed", true],
    ["completed", "timed_out", "Timed out", true], ["completed", "action_required", "Action required", true],
    ["completed", null, "Unknown"], ["new", "success", "Unknown"],
  ]) {
    assert.equal(checkLabel({ status, conclusion }), expected)
    assert.equal(needsInspection({ status, conclusion }), attention)
  }
  assert.equal(checkLabel(null), "No check data")
  assert.equal(needsInspection(null), false)
})
