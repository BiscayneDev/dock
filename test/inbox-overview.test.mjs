import test from "node:test"
import assert from "node:assert/strict"
import { subject, overview, threadHref } from "../lib/inbox-overview.ts"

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
test("only real message threads get a contextual, non-sending link", () => {
  const id = "44afa0e5-6627-4d7f-84dd-3e1680371b60"
  assert.equal(threadHref({ type: "message", raw: { conversation_id: id } }), "/assistant?id=" + id)
  assert.equal(threadHref({ type: "message", raw: { conversation_id: id + "&q=send" } }), null)
  assert.equal(threadHref({ type: "run", raw: { conversation_id: id } }), null)
})
test("overview groups completed chat turns but never hides unread items", () => {
  const raw = { conversation_id: "44afa0e5-6627-4d7f-84dd-3e1680371b60" }
  const m = { type: "message", raw, group: "done" }
  const a = { ...m, group: "needs-you" }
  const result = overview([a, a, m, m, { group: "done", type: "run" }])
  assert.equal(result.attention.length, 2)
  assert.equal(result.recent.length, 2)
})
