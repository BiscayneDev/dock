// Goals store pure helpers (migration 0025).
// Run: node --test test/goals-store.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  goalFromRow,
  goalRowValues,
  goalsFromRows,
  goalsWorkspaceId,
  mergeGoalPatch,
  supabaseGoalsEnabled,
} from "../lib/goals-store.ts"

const BASE = {
  id: "goal-1a2b3c4d",
  title: "Ship goals persistence",
  description: "Move goals out of the JSON file",
  status: "active",
  priority: "high",
  assignedTo: "chief_of_staff",
  createdAt: "2026-01-01T12:00:00.000Z",
  taskIds: ["task-1", "task-2"],
}

test("goalFromRow: returns the Goal carried in data", () => {
  assert.deepEqual(goalFromRow({ id: BASE.id, data: BASE }), BASE)
})

test("goalFromRow: falls back to the row id when data omits it", () => {
  const { id, ...withoutId } = BASE
  assert.equal(goalFromRow({ id, data: withoutId }).id, id)
})

test("goalFromRow: defaults taskIds to an empty array", () => {
  const { taskIds, ...withoutTaskIds } = BASE
  assert.deepEqual(goalFromRow({ id: BASE.id, data: withoutTaskIds }).taskIds, [])
})

test("goalFromRow: rejects non-object data and rows without any id", () => {
  assert.equal(goalFromRow({ id: BASE.id, data: null }), null)
  assert.equal(goalFromRow({ id: BASE.id, data: [BASE] }), null)
  assert.equal(goalFromRow({ id: BASE.id, data: "nope" }), null)
  assert.equal(goalFromRow({ data: {} }), null)
  assert.equal(goalFromRow(null), null)
})

test("goalsFromRows: keeps valid rows, drops malformed ones, preserves order", () => {
  const other = { ...BASE, id: "goal-deadbeef" }
  const rows = [{ id: other.id, data: other }, { id: "bad", data: 7 }, { id: BASE.id, data: BASE }]
  assert.deepEqual(goalsFromRows(rows).map((g) => g.id), [other.id, BASE.id])
  assert.deepEqual(goalsFromRows(null), [])
})

test("goalRowValues: stamps workspace, id and updated_at", () => {
  const values = goalRowValues("11111111-1111-4111-8111-111111111111", BASE)
  assert.equal(values.workspace_id, "11111111-1111-4111-8111-111111111111")
  assert.equal(values.id, BASE.id)
  assert.deepEqual(values.data, BASE)
  assert.match(values.updated_at, /^\d{4}-\d{2}-\d{2}T/)
})

test("goalRowValues: refuses to write without a workspace or goal id", () => {
  assert.throws(() => goalRowValues("", BASE), /workspaceId is required/)
  assert.throws(() => goalRowValues("ws-1", { ...BASE, id: "" }), /goal.id is required/)
})

test("mergeGoalPatch: applies the patch but pins the id", () => {
  const merged = mergeGoalPatch(BASE, {
    id: "goal-other",
    title: "Renamed",
    status: "completed",
    taskIds: ["task-3"],
  })
  assert.equal(merged.id, BASE.id)
  assert.equal(merged.title, "Renamed")
  assert.equal(merged.status, "completed")
  assert.deepEqual(merged.taskIds, ["task-3"])
  assert.equal(merged.priority, BASE.priority)
})

test("mergeGoalPatch: keeps current taskIds when the patch omits them", () => {
  const merged = mergeGoalPatch(BASE, { priority: "low" })
  assert.deepEqual(merged.taskIds, BASE.taskIds)
  assert.equal(merged.priority, "low")
})

test("supabaseGoalsEnabled: requires both the URL and the service-role key", () => {
  assert.equal(supabaseGoalsEnabled({}), false)
  assert.equal(supabaseGoalsEnabled({ NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co" }), false)
  assert.equal(
    supabaseGoalsEnabled({
      NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
    }),
    true,
  )
})

test("goalsWorkspaceId: DB only when configured and scoped, otherwise JSON fallback", () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
  }
  assert.equal(goalsWorkspaceId({ workspaceId: "ws-1" }, env), "ws-1")
  assert.equal(goalsWorkspaceId({ workspaceId: "" }, env), null)
  assert.equal(goalsWorkspaceId({}, env), null)
  assert.equal(goalsWorkspaceId(null, env), null)
  assert.equal(goalsWorkspaceId({ workspaceId: "ws-1" }, {}), null)
})
