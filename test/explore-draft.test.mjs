import test from "node:test"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { saveExploreDraft, consumeExploreDraft } from "../lib/explore-draft.ts"

function tab() {
  const items = new Map()
  return {
    items,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  }
}

test("Explore carries only a random handle and consumes an editable idea once", () => {
  const storage = tab()
  for (const idea of ["tiny 🥁", "", "  two lines\nwith spaces  "]) {
    const url = saveExploreDraft("workspace", idea, storage)
    assert.match(url, /^\/assistant\?explore=[a-f0-9-]{36}$/)
    const handle = new URL(url, "https://dock.invalid").searchParams.get("explore")
    assert.equal(consumeExploreDraft("workspace", handle, storage), idea)
    assert.equal(storage.items.size, 0)
    assert.equal(consumeExploreDraft("workspace", handle, storage), null)
  }
})

test("only the current handle in the active workspace and tab can read or clear a draft", () => {
  const storage = tab()
  assert.equal(saveExploreDraft(null, "private", storage), null)
  const old = saveExploreDraft("a", "old", storage).split("=")[1]
  const next = saveExploreDraft("a", "new", storage).split("=")[1]
  assert.notEqual(next, old)
  assert.equal(consumeExploreDraft("a", old, storage), null)
  assert.equal(consumeExploreDraft("b", next, storage), null)
  assert.equal(consumeExploreDraft("a", next, tab()), null)
  assert.equal(consumeExploreDraft("a", next, storage), "new")
})

test("expired and corrupt drafts never reach the composer", () => {
  const storage = tab()
  const handle = saveExploreDraft("a", "old", storage, Date.now() - 300_000).split("=")[1]
  const [key] = storage.items.keys()
  assert.equal(consumeExploreDraft("a", handle, storage), null)
  assert.equal(storage.items.size, 0)
  storage.setItem(key, "{")
  assert.equal(consumeExploreDraft("a", handle, storage), null)
})

test("storage failure gives no navigation target or replayable prefill", () => {
  const blocked = () => { throw new Error("blocked") }
  const storage = tab()
  assert.equal(saveExploreDraft("a", "stay", { ...storage, setItem: blocked }), null)
  const handle = saveExploreDraft("a", "idea", storage).split("=")[1]
  assert.equal(consumeExploreDraft("a", handle, { ...storage, getItem: blocked }), null)
  assert.equal(consumeExploreDraft("a", handle, { ...storage, removeItem: blocked }), null)
})

test("Explore opens a draft, not a launch or a pending chat message", () => {
  const studio = readFileSync(new URL("../components/onboarding/VentureLaunchStudio.tsx", import.meta.url), "utf8")
  const assistant = readFileSync(new URL("../app/assistant/page.tsx", import.meta.url), "utf8")
  assert.ok(studio.includes("saveExploreDraft(workspaceId, pitch)"))
  assert.ok(studio.includes("Explore with") && studio.includes("Launch venture"))
  assert.ok(assistant.includes('searchParams.get("explore")'))
  assert.ok(assistant.includes("consumeExploreDraft(workspaceId, explore)"))
  assert.ok(!assistant.includes("&q=${encodeURIComponent(trimmed)}"))
})
