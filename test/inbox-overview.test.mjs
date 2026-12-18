import test from "node:test"
import assert from "node:assert/strict"
import { subject, overview } from "../lib/inbox-overview.ts"

test("never bury a decision or flood the overview with logs", () => {
  const make = (group, n) => Array.from({ length: n }, (_, key) => ({ group, key }))
  const rows = [...make("running", 6), ...make("done", 40), ...make("needs-you", 7)]
  const result = overview(rows)
  assert.equal(result.attention.length, 7)
  assert.equal(result.active.length, 3)
  assert.equal(result.recent.length, 3)
  assert.equal(rows.length, 53)
})
test("subjects favor the task over raw Markdown, HTML or code", () => {
  assert.equal(subject("**Draft** the invite", "x".repeat(500)), "Draft the invite")
  assert.equal(subject(null, "## **Sample**\nExtra paragraphs"), "Sample")
  assert.equal(subject(null, "```html\n<!doctype html>"), "HTML preview")
  assert.ok(subject(undefined, "x".repeat(9000)).length <= 90)
})
