import test from "node:test"
import assert from "node:assert/strict"
import { actionDocument, actionRows } from "../lib/tinker/actions.ts"
import { checkedDocument } from "../lib/tinker/validate.ts"
import { key } from "../lib/tinker/stable-id.ts"
import { sharedRows, readRecords } from "../lib/tinker/records.ts"
import { trackerDocument } from "../lib/tinker/tracker.ts"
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
function mock(shared = card) {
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
              items: [shared, { ...shared, id: key("private"), crewRead: false }],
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
test("crew recommendations skip built-in examples before discovery counts and read limits", async () => {
  const samples = [{ name: "Launch demo", example: true, notes: "x".repeat(12001) }]
  const live = Array.from({length: 50}, (_, i) => ({
    name: "Initiative " + i, example: false, date: "2026-12-30",
  }))
  const html = trackerDocument("Build a GTM tracker for Finch Studio")
  const shared = { ...card, html, trackerState: JSON.stringify([...samples, ...live]) }
  const admin = mock(shared)
  const events = []
  const tool = buildWorkerTools({
    ...scope, mode: "plan", trackerAccess: true, admin, runId: "run",
    recordEvent: (...args) => events.push(args),
  }).tinker_records
  const summary = await tool.execute({})
  assert.equal(summary.tools.length, 1)
  assert.equal(summary.tools[0].count, 50)
  assert.equal(summary.tools[0].records, undefined)
  const result = await tool.execute({ canvasId, toolId: id })
  assert.deepEqual(result.tools[0].records, live)
  assert.equal(result.tools[0].truncated, false)
  assert.deepEqual(events.map(([,e]) => e.count), [50, 50])
  assert.deepEqual(sharedRows(shared), [...samples, ...live])
  const tooMany = mock({...shared, trackerState: JSON.stringify([...live, live[0]])})
  const limited = (await readRecords(tooMany, scope, {canvasId})).tools[0]
  assert.equal(limited.count, 51)
  assert.equal(limited.truncated, true)
  assert.equal(limited.records.length, 50)
})
test("example-only pipelines have zero crew records; custom and weekly rows keep their own semantics", async () => {
  const read = async (html, data) => (await readRecords(
    mock({...card, html, trackerState: JSON.stringify(data)}), scope, {canvasId, toolId: id},
  )).tools[0]
  const data = [{name:"Launch demo",example:true}]
  const marker = '<meta name="dock-examples" content="1">'
  const html = trackerDocument("Build a sales pipeline")
  assert.ok(html.includes(marker))
  const legacy = html.replace(marker, "")
  for (const source of [legacy, html.replace("const real=rows.filter(r=>!r.example)", "const real=rows")]) {
    const result = await read(source, data)
    assert.equal(result.count, 0)
    assert.deepEqual(result.records, [])
    assert.equal(result.truncated, false)
  }
  const unmarked = [...data, {example:"text"}, null, "sample", {example:false}]
  assert.deepEqual((await read('<meta name="dock-tracker" content="1">', unmarked)).records, unmarked)
  assert.deepEqual((await read(actionDocument, rows)).records, rows)
  assert.deepEqual((await read(html, unmarked)).records, unmarked.slice(1))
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
