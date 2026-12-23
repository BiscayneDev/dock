// Disposable child. Return no draft to Dock after the local SDK has persisted its turn.
import { once } from "node:events"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import assert from "node:assert/strict"
import { nanocodeBuilder, loadSdk } from "./runtime.mjs"
import { fakeHost } from "./fixture.mjs"

const [{ root, job, rows, draft, mode }] = await once(process,"message")
const sdk = await loadSdk(process.env.NANOCODE_ARCHIVE, mkdtempSync(join(root, "child-")))
const host = fakeHost(draft, rows)
if (mode==="pending") {
  const dispatch = host.dispatch
  host.dispatch = async (...args) => {
    const response = await dispatch(...args)
    if (host.counts().requests === 2) process.exit(78)
    return response
  }
}
// Only the parent has the disposable service client. Wait for each durable
// acknowledgement before advancing the SDK or simulating process loss.
job.record = async (op,data) => {
  if (op==="checkpoint" && mode==="priced") process.exit(79)
  const ack = once(process,"message")
  process.send({op,data})
  assert.equal((await ack)[0],"stored")
}
const engine = nanocodeBuilder(sdk,root,{snapshot:job.snapshot,buildPrompt:()=>job.prompt},()=>host)
const turn = await engine.perform("build",job.revision,job)
assert.equal(turn.cents, 2)
assert.deepEqual(host.counts(), { requests: 2, reads: 1 })
process.exit(77)
