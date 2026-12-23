import test from "node:test"
import assert from "node:assert/strict"
import { createHmac, randomUUID } from "node:crypto"
import { readInboxBrief, inboxProposal } from "../lib/inbox-brief.ts"

test("signed v1 proposal accepts only the closed synthetic event", () => {
  const now = 1800000000
  const event = { v: 1, owner: randomUUID(), workspace: randomUUID(), account: "fixture-inbox",
    link: "fixture-link-0001", occurrence: randomUUID(), watch: randomUUID(), kind: "synthetic.partner-reply" }
  function read(extra, timestamp = now, key = "test", suffix = "") {
    const raw = JSON.stringify({ ...event, ...extra })
    const headers = new Headers({
      "x-dinghy-signature": createHmac("sha256", key).update(timestamp + "." + raw).digest("hex"),
      "x-dinghy-timestamp": String(timestamp),
    })
    return readInboxBrief(raw + suffix, headers, "test", now)
  }
  assert.deepEqual(read({}), event)
  for (const extra of [{ v: 2 }, { kind: "run" }, { account: "other" }, { owner: [event.owner] },
    { goal: "send mail" }, { budget: 100 }, { approve: true }]) assert.equal(read(extra), null)
  assert.equal(read({}, now - 301), null)
  assert.equal(read({}, now + 301), null)
  assert.equal(read({}, now, "wrong"), null)
  assert.equal(read({}, now, "test", " "), null)
})

test("scoped composer requires a workspace specialist and keeps approval explicit", () => {
  const chief = { key: "chief", isChief: true }
  assert.equal(inboxProposal([chief]), null)
  const p = inboxProposal([chief, { key: "deal-flow", isChief: false }])
  assert.equal(p.assignments.length, 1)
  assert.equal(p.budgetCents, 1)
  assert.equal(p.agentKey, "deal-flow")
  assert.match(p.assignments[0].prompt, /No outreach/)
})
