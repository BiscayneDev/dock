import assert from "node:assert/strict"
import test from "node:test"
import { MAX_HTML_PREVIEW_BYTES } from "../lib/html-preview-pure.ts"
import { forkSrcDoc, startFork, updateFork } from "../lib/preview-fork.ts"

const original = "<p>First</p>"
const edit = (state, draft) => updateFork(state, { type: "edit", draft })
const run = state => updateFork(state, { type: "run" })

test("only Run publishes a draft; comparing never runs later edits", () => {
  const initial = startFork(original)
  assert.equal(initial.draft, original)
  const edited = edit(initial, "second")
  assert.equal(edited.view, null)
  assert.equal(edited.current, original)
  const published = run(edited)
  assert.equal(published.view, "fork")
  const comparison = updateFork(edit(published, "third"), { type: "original" })
  assert.equal(comparison.view, "original")
  const back = updateFork(comparison, { type: "fork" })
  assert.equal(back.current, "second")
  assert.equal(back.draft, "third")
})
test("Undo restores just the previous distinct run, including the initial copy", () => {
  const initial = startFork(original)
  const second = run(edit(initial, "second"))
  const third = run(edit(second, "third"))
  const undo = state => updateFork(state, { type: "undo" })
  assert.equal(undo(second).current, original)
  const restored = undo(run(third))
  assert.equal(restored.current, "second")
  assert.equal(restored.draft, "second")
  assert.equal(undo(restored), restored)
  const dirty = edit(third, "unsaved")
  assert.equal(undo(dirty), dirty)
})
test("rejects oversized UTF-8 edits without silently executing a clipped document", () => {
  const initial = startFork(original)
  const exact = "é".repeat(MAX_HTML_PREVIEW_BYTES / 2)
  assert.equal(run(edit(initial, exact)).current, exact)
  const overflow = edit(initial, exact + "!")
  assert.equal(overflow.draft === original, true)
  assert.equal(overflow.tooLarge, true)
  assert.equal(run(overflow).view, null)
  assert.equal(run(edit(overflow, "  ")).view, null)
  assert.equal(run(edit(overflow, "valid")).current, "valid")
})
test("fork sandbox applies a local resource policy before any user markup", () => {
  const doc = forkSrcDoc('<script>void 0</script><head></head>', "local-id")
  assert.match(doc, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*img-src data:; font-src data:;/i)
  assert.match(doc, /dock-preview-height/)
  assert.match(doc, /local-id/)
})