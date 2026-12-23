import { test } from "node:test"
import assert from "node:assert/strict"
import { checkReply } from "../lib/beacon-quality.ts"
import { dashboard } from "../lib/beacon-dashboard.ts"
import { guide } from "../lib/beacon.ts"
import { compareRuns, matchRuns } from "../lib/beacon-trends.ts"

const critic = { verdict: "pass", p0: [], p1: [], summary: "No blockers", revised: false }
const base = (id, signals = {}, opts = {}) => ({
  id: String(id),
  surface: "Work",
  agent: "builder",
  at_time: new Date(1000 * id).toISOString(),
  status: "succeeded",
  cohort: 1,
  events: [{ kind: "tool_call", data: { tool: "github_read_file" } }],
  signals,
  ...opts,
})
const report = (...rows) => dashboard(rows, "ws", "owner")
test("No affirmative learning from unavailable, stale, absent or malformed reviews", () => {
  const d = report(
    base(1, { critic: { ...critic, unavailable: true } }),
    base(2, { critic: { verdict: "pass" } }),
    base(3),
    base(4, { critic: { ...critic, revised: true, reverified: false } }),
  )
  assert.deepEqual(
    d.observations.map((r) => r.critic),
    ["unavailable", "unavailable", "none", "unavailable"],
  )
  assert.deepEqual([d.lessons[0].unknown, d.lessons[0].wins], [4, 0])
  assert.equal(guide(d.lessons, "builder", "read file").tools({ github_read_file: {} }), "")
})
test("Checks drive next guidance, record application and stop suggesting after contrary evidence", () => {
  const a = base(1, { critic }),
    b = base(2, { critic }),
    ignored = base(3, { duplicate: true, action: "request_changes" })
  const d = report(a, b, ignored)
  assert.equal(d.lessons[0].uses, 2)
  const g = guide(d.lessons, "builder", "read file")
  assert.match(g.tools({ github_read_file: {} }), /github_read_file/)
  const next = base(4, { critic, action: "request_changes" })
  next.events.push({ kind: "beacon", data: g.snapshot() })
  const after = report(a, b, ignored, next)
  assert.equal(after.lessons[0].applied, 1)
  assert.equal(guide(after.lessons, "builder", "read file").tools({ github_read_file: {} }), "")
  assert.equal(matchRuns(after.observations).length, 1)
})
test("Missing proposal yields a specific reminder only on required proposals", () => {
  const g = guide(report(base(1, { missing: true }, { status: "failed" })).lessons, "builder", "fix")
  assert.equal(g.correction(false), "")
  assert.match(g.correction(true), /proposal was staged/)
})
test("Chat checks use actual tool results and respect explicit structure", () => {
  const tools = [{ toolName: "github_activity", output: { ok: true, repos: [{ repo: "tenant/dock" }] } }]
  assert.equal(checkReply("list", "tenant/dock", tools, false), "matched-repos")
  assert.equal(checkReply("list", "tenant/dock and tenant/fake", tools, false), "unchecked")
  assert.equal(checkReply("list", "https://example.org/", tools, false), "unverified-links")
  assert.equal(checkReply("JSON only", "{}", [], true), "interrupted")
  assert.equal(checkReply("JSON only", "not JSON", [], false), "invalid-json")
  assert.equal(checkReply("exactly 2 bullets", "- one\n- two", [], false), "right-count")
  const d = report(...[1, 2].map((i) => base(i, { reply: "valid-json" }, { surface: "Chat" })))
  assert.equal(d.lessons.find((l) => l.kind === "Tool").wins, 0)
  assert.equal(d.lessons.find((l) => l.kind === "Skill").wins, 2)
})
test("No fabricated preview or mismatched comparison", () => {
  const d = report(...[null, true, false].map((preview, i) => base(i, { preview }, { surface: "Tinker" })))
  assert.deepEqual(
    d.observations.map((r) => r.auto),
    ["unknown", "pass", "fail"],
  )
  const [, a, b] = d.observations
  assert.equal(compareRuns([[a, b]]).automatic.delta, -1)
  assert.equal(compareRuns([[a, { ...b, check: "Decision" }]]).automatic, null)
})
