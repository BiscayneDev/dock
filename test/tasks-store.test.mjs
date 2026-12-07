import test from "node:test"
import assert from "node:assert/strict"
import {
  fromTaskRow,
  supabaseTasksEnabled,
  tasksStoreMode,
  tasksWorkspaceId,
  toTaskRow,
} from "../lib/tasks-store.ts"

const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc" }
const EMPTY = { NEXT_PUBLIC_SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }

const task = {
  id: "task-1",
  title: "Ship it",
  column: "backlog",
  priority: "medium",
  assignee: "unassigned",
  tags: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
}

test("supabase is only enabled with both url and service role key", () => {
  assert.equal(supabaseTasksEnabled(ENV), true)
  assert.equal(supabaseTasksEnabled(EMPTY), false)
  assert.equal(supabaseTasksEnabled({ NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL }), false)
  assert.equal(supabaseTasksEnabled({ SUPABASE_SERVICE_ROLE_KEY: "svc" }), false)
})

test("a DB-backed call needs Supabase env plus a workspace id", () => {
  assert.equal(tasksWorkspaceId({ workspaceId: "ws-1" }, ENV), "ws-1")
  assert.equal(tasksWorkspaceId({ workspaceId: "ws-1" }, EMPTY), null)
  assert.equal(tasksWorkspaceId(null, ENV), null)
  assert.equal(tasksWorkspaceId({}, ENV), null)
  assert.equal(tasksWorkspaceId({ workspaceId: "" }, ENV), null)
})

test("store mode picks supabase only when both conditions hold", () => {
  assert.equal(tasksStoreMode({ workspaceId: "ws-1" }, ENV), "supabase")
  assert.equal(tasksStoreMode(null, ENV), "file")
  assert.equal(tasksStoreMode({ workspaceId: "ws-1", isOwner: false }, ENV), "supabase")
  assert.equal(tasksStoreMode({ workspaceId: "ws-1" }, EMPTY), "file")
})

test("toTaskRow stores the whole task in data and keys by workspace", () => {
  const row = toTaskRow("ws-1", task)
  assert.equal(row.workspace_id, "ws-1")
  assert.equal(row.id, "task-1")
  assert.deepEqual(row.data, task)
  assert.equal(row.updated_at, task.updatedAt)
})

test("fromTaskRow accepts jsonb objects and stringified jsonb", () => {
  assert.deepEqual(fromTaskRow({ data: task }), task)
  assert.deepEqual(fromTaskRow({ data: JSON.stringify(task) }), task)
})
