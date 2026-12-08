// Activity store pure helpers (migration 0026).
// Run: node --test test/activity-store.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  activitiesFromRows,
  activityFromRow,
  activityRowValues,
  activityWorkspaceId,
  normalizeActivityId,
  sortActivityEntries,
  supabaseActivityEnabled,
  trimActivityEntries,
} from "../lib/activity-store.ts"

const UUID = "11111111-1111-4111-8111-111111111111"

const BASE = {
  id: UUID,
  taskId: "task-1",
  taskTitle: "Ship activity persistence",
  agent: "chief_of_staff",
  action: "completed",
  summary: "moved to done",
  timestamp: "2026-01-01T12:00:00.000Z",
}

test("activityFromRow: returns the entry carried in data", () => {
  assert.deepEqual(activityFromRow({ id: UUID, data: BASE }), BASE)
})

test("activityFromRow: falls back to the row id when data omits it", () => {
  const { id, ...withoutId } = BASE
  assert.equal(activityFromRow({ id, data: withoutId }).id, id)
})

test("activityFromRow: rejects non-object data and rows without any id", () => {
  assert.equal(activityFromRow({ id: UUID, data: null }), null)
  assert.equal(activityFromRow({ id: UUID, data: [BASE] }), null)
  assert.equal(activityFromRow({ id: UUID, data: "nope" }), null)
  assert.equal(activityFromRow({ data: {} }), null)
  assert.equal(activityFromRow(null), null)
})

test("activitiesFromRows: keeps valid rows, drops malformed ones, preserves order", () => {
  const other = { ...BASE, id: "22222222-2222-4222-8222-222222222222" }
  const rows = [{ id: other.id, data: other }, { id: "bad", data: 7 }, { id: UUID, data: BASE }]
  assert.deepEqual(activitiesFromRows(rows).map((e) => e.id), [other.id, UUID])
  assert.deepEqual(activitiesFromRows(null), [])
})

test("normalizeActivityId: keeps UUIDs, replaces anything else", () => {
  assert.equal(normalizeActivityId(UUID), UUID)
  const replaced = normalizeActivityId("not-a-uuid")
  assert.match(replaced, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  assert.notEqual(replaced, "not-a-uuid")
  assert.match(normalizeActivityId(undefined), /^[0-9a-f-]{36}$/i)
})

test("activityRowValues: stamps workspace and a UUID row id", () => {
  const values = activityRowValues("ws-1", BASE)
  assert.equal(values.workspace_id, "ws-1")
  assert.equal(values.id, UUID)
  assert.deepEqual(values.data, BASE)
  assert.equal(values.created_at, BASE.timestamp)
})

test("activityRowValues: replaces a non-UUID client id consistently in id and data", () => {
  const values = activityRowValues("ws-1", { ...BASE, id: "client-id" })
  assert.match(values.id, /^[0-9a-f-]{36}$/i)
  assert.equal(values.data.id, values.id)
})

test("activityRowValues: refuses to write without a workspace or entry id", () => {
  assert.throws(() => activityRowValues("", BASE), /workspaceId is required/)
  assert.throws(() => activityRowValues("ws-1", { ...BASE, id: "" }), /entry.id is required/)
})

test("sortActivityEntries / trimActivityEntries: newest first, capped at 200", () => {
  const older = { ...BASE, id: "22222222-2222-4222-8222-222222222222", timestamp: "2025-01-01T00:00:00.000Z" }
  assert.deepEqual(sortActivityEntries([older, BASE]).map((e) => e.id), [UUID, older.id])

  const many = Array.from({ length: 205 }, (_, i) => ({
    ...BASE,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }))
  const trimmed = trimActivityEntries(many)
  assert.equal(trimmed.length, 200)
  assert.equal(trimmed[0].timestamp > trimmed[199].timestamp, true)
  assert.equal(trimActivityEntries(many, 10).length, 10)
})

test("supabaseActivityEnabled: requires both the URL and the service-role key", () => {
  assert.equal(supabaseActivityEnabled({}), false)
  assert.equal(supabaseActivityEnabled({ NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co" }), false)
  assert.equal(
    supabaseActivityEnabled({
      NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
    }),
    true,
  )
})

test("activityWorkspaceId: DB only when configured and scoped, otherwise JSON fallback", () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
  }
  assert.equal(activityWorkspaceId({ workspaceId: "ws-1" }, env), "ws-1")
  assert.equal(activityWorkspaceId({ workspaceId: "" }, env), null)
  assert.equal(activityWorkspaceId({}, env), null)
  assert.equal(activityWorkspaceId(null, env), null)
  assert.equal(activityWorkspaceId({ workspaceId: "ws-1" }, {}), null)
})
