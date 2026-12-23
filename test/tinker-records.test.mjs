import test from "node:test"
import assert from "node:assert/strict"
import { actionDocument, actionRows } from "../lib/tinker/actions.ts"
import { checkedDocument } from "../lib/tinker/validate.ts"
import { key } from "../lib/tinker/stable-id.ts"
import { sharedRows, readRecords } from "../lib/tinker/records.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"
import { validBoard } from "../lib/tinker/board.ts"
const id = key("card"),
  canvasId = key("canvas")
const rows = actionRows([{ role: "org/dock", takeaway: "</script>" }])
const card = {
  id,
  version: 1,
  name: "Weekly actions",
  left: 0,
  top: 0,
  w: 800,
  angle: 0,
  kind: "html",
  crewRead: true,
  html: actionDocument,
  trackerState: JSON.stringify(rows),
}
const scope = { workspaceId: "ws", ownerId: "user" }
function mock() {
  const query = {
    select() {
      return this
    },
    eq(k, v) {
      assert.equal(
        v,
        { owner_id: "user", workspace_id: "ws", conversation_id: canvasId }[k],
      )
      return this
    },
    order() {
      return this
    },
    limit() {
      return {
        data: [
          {
            conversation_id: canvasId,
            revision: 3,
            snapshot: {
              items: [card, { ...card, id: key("private"), crewRead: false }],
            },
          },
        ],
      }
    },
  }
  return {
    from(name) {
      assert.equal(name, "tinker_boards")
      return query
    },
  }
}
test("stable tracker identity and valid sandbox artifact with separate private data", () => {
  assert.equal(key("card"), id)
  assert.notEqual(id, canvasId)
  assert.equal(checkedDocument(actionDocument), actionDocument)
  assert.equal(actionDocument.includes("org/dock"), false)
  assert.ok(validBoard({ items: [card], lines: [] }))
  assert.equal(sharedRows({ ...card, crewRead: false }), null)
  assert.equal(sharedRows({ ...card, trackerState: "{}" }), null)
})
test("crew discovery returns only shared metadata and exact read restores data", async () => {
  const summary = await readRecords(mock(), scope, {})
  assert.equal(summary.tools.length, 1)
  assert.equal(summary.tools[0].records, undefined)
  const read = await readRecords(mock(), scope, { canvasId, toolId: id })
  assert.deepEqual(read.tools[0].records, rows)
  assert.ok((await readRecords(mock(), scope, { canvasId: "bad" })).error)
})
test("worker checks deny rules before reading and records only metadata", async () => {
  const events = []
  const ctx = {
    ...scope,
    mode: "plan",
    admin: mock(),
    runId: "run",
    recordEvent: (...args) => events.push(args),
  }
  assert.equal(buildWorkerTools(ctx).tinker_records, undefined)
  ctx.trackerAccess = true
  assert.equal(
    buildWorkerTools({ ...ctx, deny: ["tinker_records"] }).tinker_records,
    undefined,
  )
  assert.equal(
    buildWorkerTools({ ...ctx, mode: "explore" }).tinker_records,
    undefined,
  )
  const result = await buildWorkerTools(ctx).tinker_records.execute({
    canvasId,
    toolId: id,
  })
  assert.equal(result.tools[0].count, 1)
  assert.equal(events[0][1].revision, 3)
  assert.ok(!JSON.stringify(events).includes("org/dock"))
})
