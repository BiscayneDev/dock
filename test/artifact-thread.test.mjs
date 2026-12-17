import test from "node:test"
import assert from "node:assert/strict"
import { delivery, nextId, revision, parseEdit } from "../lib/artifact-thread.ts"
const html = "<main>First</main>"
const source = '```html title="First"\n' + html + "\n```"
test("only one unambiguous local preview becomes a delivery", () => {
  const a = delivery(source, [])
  assert.equal(a.title, "First")
  assert.equal(a.version, 1)
  assert.notEqual(a.id, delivery(source, []).id)
  assert.equal(delivery(source + source, []), null)
  assert.equal(delivery("https://getdinghy.sh/p/abcdefgh", []), null)
  assert.equal(delivery(source.replace(html, "ü".repeat(60000)), []), null)
  assert.equal(delivery("Ready", [{ title: "First", html }]).html, html)
})
test("one stable unique message slot per parent, not per note", () => {
  const a = delivery(source, [])
  const b = revision(a, "second", "<main>New</main>")
  assert.equal(b.version, 2)
  assert.equal(b.id, a.id)
  assert.equal(nextId(a), nextId({ ...a, note: "race" }))
  assert.notEqual(nextId(a), nextId(b))
  assert.notEqual(nextId(a), nextId(delivery(source, [])))
})
test("edits cannot supply source or spoof project", () => {
  for (const input of [
    null,
    {},
    { version: 1, note: " " },
    { version: -1, note: "hi" },
    { version: 1, note: "hi", html },
    { version: 1, note: "x".repeat(2001) },
  ])
    assert.equal(parseEdit(input), null)
  assert.deepEqual(parseEdit({ version: 2, note: " hi " }), { version: 2, note: "hi" })
})
