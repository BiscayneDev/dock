import test from "node:test"
import assert from "node:assert/strict"
import { repoDraft, trackerDraft, tools, tasks } from "../lib/studio.ts"
import { tinkerIntent } from "../components/assistant/tinker-intent.ts"
test("repository work stays in Chief with an explicit target and approval boundary", () => {
  for (const [, task] of tasks) {
    const draft = repoDraft("org/project", task)
    assert.match(draft, /org\/project/)
    assert.match(draft, /approval in Inbox/)
    assert.equal(tinkerIntent(draft), null)
  }
})
test("weekly tracker keeps ranked findings in an editable bounded prompt", () => {
  const draft = trackerDraft(
    ["Two", "One", "Four", "Three"].map((role) => ({
      role,
      takeaway: "action".repeat(200),
    })),
  )
  assert.ok(draft.indexOf("Two") < draft.indexOf("One"))
  assert.ok(draft.length <= 1400)
  assert.equal(tools.length, 3)
})
