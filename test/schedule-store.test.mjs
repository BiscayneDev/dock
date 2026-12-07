// Agent schedule store pure helpers (migration 0024).
// Run: node --test test/schedule-store.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  changesScheduleTiming,
  isMissingSchedulesTableError,
  mergeSchedulePatch,
  scheduleFromRow,
  scheduleRowValues,
  schedulesFromRows,
  supabaseConfigured,
} from "../lib/schedule-store.ts"
import { calculateNextRun } from "../lib/schedules.ts"

const BASE = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Morning brief",
  agent: "chief_of_staff",
  prompt: "Summarize overnight work",
  frequency: "daily",
  hour: 9,
  enabled: true,
  lastRunAt: null,
  nextRunAt: null,
  lastStatus: null,
  lastError: null,
  createdAt: "2026-01-01T12:00:00.000Z",
}

test("scheduleFromRow: returns the AgentSchedule carried in data", () => {
  const schedule = scheduleFromRow({ id: BASE.id, data: BASE })
  assert.deepEqual(schedule, BASE)
})

test("scheduleFromRow: falls back to the row id when data omits it", () => {
  const { id, ...withoutId } = BASE
  assert.equal(scheduleFromRow({ id, data: withoutId }).id, id)
})

test("scheduleFromRow: rejects non-object data and rows without any id", () => {
  assert.equal(scheduleFromRow({ id: BASE.id, data: null }), null)
  assert.equal(scheduleFromRow({ id: BASE.id, data: [BASE] }), null)
  assert.equal(scheduleFromRow({ id: BASE.id, data: "nope" }), null)
  assert.equal(scheduleFromRow({ data: {} }), null)
  assert.equal(scheduleFromRow(null), null)
})

test("schedulesFromRows: keeps valid rows, drops malformed ones, preserves order", () => {
  const other = { ...BASE, id: "22222222-2222-4222-8222-222222222222" }
  const rows = [{ id: other.id, data: other }, { id: "bad", data: 7 }, { id: BASE.id, data: BASE }]
  assert.deepEqual(schedulesFromRows(rows).map((s) => s.id), [other.id, BASE.id])
  assert.deepEqual(schedulesFromRows(null), [])
})

test("scheduleRowValues: stamps workspace, id and updated_at", () => {
  const values = scheduleRowValues("ws-1", BASE)
  assert.equal(values.workspace_id, "ws-1")
  assert.equal(values.id, BASE.id)
  assert.deepEqual(values.data, BASE)
  assert.match(values.updated_at, /^\d{4}-\d{2}-\d{2}T/)
})

test("scheduleRowValues: refuses to write without a workspace or schedule id", () => {
  assert.throws(() => scheduleRowValues("", BASE), /workspaceId is required/)
  assert.throws(() => scheduleRowValues("ws-1", { ...BASE, id: "" }), /schedule.id is required/)
})

test("mergeSchedulePatch: applies the patch but pins id and createdAt", () => {
  const merged = mergeSchedulePatch(BASE, {
    id: "33333333-3333-4333-8333-333333333333",
    createdAt: "2030-01-01T00:00:00.000Z",
    name: "Renamed",
    enabled: false,
  })
  assert.equal(merged.id, BASE.id)
  assert.equal(merged.createdAt, BASE.createdAt)
  assert.equal(merged.name, "Renamed")
  assert.equal(merged.enabled, false)
  assert.equal(merged.prompt, BASE.prompt)
})

test("changesScheduleTiming: true for frequency/hour/dayOfWeek/enabled, false otherwise", () => {
  assert.equal(changesScheduleTiming({ frequency: "hourly" }), true)
  assert.equal(changesScheduleTiming({ hour: 7 }), true)
  assert.equal(changesScheduleTiming({ dayOfWeek: 3 }), true)
  assert.equal(changesScheduleTiming({ enabled: false }), true)
  assert.equal(changesScheduleTiming({ name: "x" }), false)
  assert.equal(changesScheduleTiming({ lastStatus: "success", nextRunAt: null }), false)
  assert.equal(changesScheduleTiming({}), false)
})

test("PATCH flow: a timing change recomputes a future nextRunAt, a rename does not", () => {
  const patched = mergeSchedulePatch(BASE, { hour: 6 })
  const next = calculateNextRun(patched)
  assert.ok(next.getTime() > Date.now())
  assert.equal(next.getHours(), 6)

  const renamed = mergeSchedulePatch(BASE, { name: "Renamed" })
  assert.equal(renamed.nextRunAt, BASE.nextRunAt)
})

test("isMissingSchedulesTableError: detects pre-migration deploys only", () => {
  assert.equal(isMissingSchedulesTableError({ code: "42P01", message: "relation does not exist" }), true)
  assert.equal(isMissingSchedulesTableError({ code: "PGRST205", message: "not found" }), true)
  assert.equal(isMissingSchedulesTableError({ message: 'relation "public.agent_schedules" does not exist' }), true)
  assert.equal(isMissingSchedulesTableError({ code: "23505", message: "duplicate key" }), false)
  assert.equal(isMissingSchedulesTableError(null), false)
})

test("supabaseConfigured: requires both the URL and the service-role key", () => {
  const saved = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  try {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    assert.equal(supabaseConfigured(), false)

    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co"
    assert.equal(supabaseConfigured(), false)

    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role"
    assert.equal(supabaseConfigured(), true)
  } finally {
    if (saved.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url
    if (saved.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key
  }
})
