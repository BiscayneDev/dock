import { test } from "node:test"
import assert from "node:assert/strict"
import { beaconReport, guide } from "../lib/beacon.ts"
import { prepareBeacon, projectUsage } from "../lib/beacon-server.ts"
import { recallOrder } from "../lib/beacon-recall.ts"

const tool = (tool) => ({ kind: "tool_call", data: { tool } })
const model = (data) => ({ kind: "model_call", data })
const row = (events, opts = {}) => ({ agent: "builder", status: "succeeded", assessment:{auto:"pass",check:"Build review"}, events, ...opts })
const read = tool("github_read_file")
test("One vote per run, errors and shared corrections count against it", () => {
  const report = beaconReport([
    row([read, read]),
    row([read], { negative: true }),
    row([read, { kind: "tool_error" }]),
  ])
  assert.equal(report.lessons[0].wins, 1)
  assert.equal(report.lessons[0].uses, 3)
  assert.equal(guide(report.lessons, "builder", "read file").tools({ github_read_file: {} }), "")
})
test("Only available, relevant read tools for the same agent earn suggestions", () => {
  const r = row([read, tool("propose_github_pr")])
  const { lessons } = beaconReport([r, r])
  const available = { github_read_file: {}, propose_github_pr: {} }
  assert.equal(guide(lessons, "builder", "file").tools({ propose_github_pr: {} }), "")
  assert.equal(guide(lessons, "builder", "write a poem").tools(available), "")
  assert.equal(guide(lessons, "lead", "file").tools(available), "")
  const b = guide(lessons, "builder", "file")
  assert.match(b.tools(available), /github_read_file/)
  assert.equal(beaconReport([r, r, row([{ kind: "beacon", data: b.snapshot() }])]).lessons[0].applied, 1)
})
test("Metered, mixed, missing and free runs remain distinct", () => {
  const x = beaconReport([
    row([model({ costUsd: 0.01, criticCostUsd: 0.02 })]),
    row([model({ costUsd: 0 })]),
    row([model({ costCents: 7, estimated: true }), model({ costUsd: 0.01 })]),
    row([model({ costUsd: 0.03 }), model({})]),
    row(null),
  ])
  assert.deepEqual([x.priced, x.estimated, x.reportedUsd, x.estimatedUsd], [2, 1, 0.03, 0.08])
  assert.equal(x.recent[3].usd, null)
})
test("Tinker detects repeated repairs without reading any generated code", () => {
  const m = model({ role: "builder", costUsd: 0.02 })
  const r = row([m, m], { surface: "Tinker" })
  assert.match(guide(beaconReport([r, r]).lessons, "builder", "").tinker(), /compact/)
  assert.equal(guide(beaconReport([r]).lessons, "builder", "").tinker(), "")
})
test("Knowledge preferences never outrank more relevant results", () => {
  const r = row([{ kind: "beacon", data: { used: [{ kind: "Knowledge", name: "B" }] } }])
  const b = guide(beaconReport([r, r]).lessons, "builder", "")
  const hits = ["A", "B", "C"].map((title, i) => ({ title, score: i === 2 ? 3 : 1 })).sort(recallOrder(b))
  assert.deepEqual(
    hits.map((x) => x.title),
    ["C", "B", "A"],
  )
})
test("Workspace assignment restricts skill injection and records only metadata", async () => {
  const db = {
    rpc: () => ({ abortSignal: () => ({ data: [] }) }),
    from: () => ({
      select() {
        return this
      },
      eq() {
        return this
      },
      order: () => ({
        data: [
          { name: "builder", kind: "assignment", data: { skills: ["React"] } },
          ...["React", "Other"].map((name) => ({
            kind: "external",
            name,
            data: { description: "React reference" },
          })),
        ],
      }),
    }),
  }
  const b = await prepareBeacon(db, "ws", "owner", "builder", "Build React")
  assert.match(b.skillBlock, /React reference/)
  assert.deepEqual(b.snapshot().used, [{ kind: "Skill", name: "React" }])
  assert.equal((await prepareBeacon(db, "ws", "owner", "lead", "Build React")).skillBlock, "")
})
test("Project savings fail closed when workspace credential cannot be resolved", async () => {
  assert.equal(await projectUsage({}, "ws", "owner"), null)
})
