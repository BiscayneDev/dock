import test from "node:test"
import assert from "node:assert/strict"
import {
  MAX_MESSAGES,
  listMessages,
  compareMessages,
  messageFromRow,
  messagesFromRows,
  messagesWorkspaceId,
  normalizeMessageId,
  sanitizeMessage,
  supabaseMessagesEnabled,
  surplusIds,
  toMessageRow,
} from "../lib/agent-messages-store.ts"

const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc" }
const EMPTY = { NEXT_PUBLIC_SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }
const WS = "11111111-1111-4111-8111-111111111111"
const MSG_ID = "22222222-2222-4222-8222-222222222222"

const message = {
  id: MSG_ID,
  from: "chief",
  to: "builder",
  content: "Delegating task: ship it",
  type: "delegation",
  taskId: "task-1",
  taskTitle: "Ship it",
  timestamp: "2026-01-02T00:00:00.000Z",
  read: false,
}

test("supabase is only enabled with url + service role key", () => {
  assert.equal(supabaseMessagesEnabled(ENV), true)
  assert.equal(supabaseMessagesEnabled(EMPTY), false)
  assert.equal(supabaseMessagesEnabled({ NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL }), false)
  assert.equal(supabaseMessagesEnabled({ SUPABASE_SERVICE_ROLE_KEY: "svc" }), false)
})

test("a DB-backed call needs Supabase env plus a workspace id", () => {
  assert.equal(messagesWorkspaceId(WS, ENV), WS)
  assert.equal(messagesWorkspaceId(WS, EMPTY), null)
  assert.equal(messagesWorkspaceId(null, ENV), null)
  assert.equal(messagesWorkspaceId("", ENV), null)
  assert.equal(messagesWorkspaceId(undefined, ENV), null)
})

test("non-uuid message ids are replaced, uuid ids are kept", () => {
  assert.equal(normalizeMessageId(MSG_ID), MSG_ID)
  const generated = normalizeMessageId("task-1")
  assert.notEqual(generated, "task-1")
  assert.match(generated, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.match(normalizeMessageId(undefined), /^[0-9a-f-]{36}$/)
})

test("toMessageRow stores the whole message in data and keys by workspace", () => {
  const row = toMessageRow(WS, message)
  assert.equal(row.workspace_id, WS)
  assert.equal(row.id, MSG_ID)
  assert.deepEqual(row.data, message)
  assert.throws(() => toMessageRow("", message), /workspaceId is required/)
})

test("messageFromRow round-trips the full AgentMessage shape", () => {
  const restored = messageFromRow({ id: MSG_ID, data: message })
  assert.deepEqual(restored, message)
  assert.equal(restored.read, false)
  assert.equal(restored.type, "delegation")
  assert.equal(restored.taskId, "task-1")
})

test("messageFromRow tolerates a jsonb string payload", () => {
  // jsonb normally arrives parsed; a string column must not crash the stream.
  const restored = messageFromRow({ id: MSG_ID, data: JSON.stringify(message) })
  assert.equal(restored, null)
})

test("malformed rows are dropped, valid ones survive", () => {
  assert.equal(messageFromRow(null), null)
  assert.equal(messageFromRow({ id: MSG_ID }), null)
  assert.equal(messageFromRow({ id: MSG_ID, data: [] }), null)
  assert.equal(messageFromRow({ id: MSG_ID, data: { from: "chief" } }), null)
  assert.equal(sanitizeMessage(null), null)
  assert.equal(sanitizeMessage({ from: "a", to: "b" }), null)

  const rows = [
    { id: MSG_ID, data: message },
    { id: "bad", data: { from: 1 } },
    { id: "33333333-3333-4333-8333-333333333333", data: { ...message, id: undefined, timestamp: "2026-01-03T00:00:00.000Z" } },
  ]
  const out = messagesFromRows(rows)
  assert.equal(out.length, 2)
  // newest first, and the row id fills in a missing data.id
  assert.equal(out[0].id, "33333333-3333-4333-8333-333333333333")
  assert.equal(out[1].id, MSG_ID)
})

test("read defaults to false unless the row says true", () => {
  const restored = messageFromRow({ id: MSG_ID, data: { ...message, read: "yes" } })
  assert.equal(restored.read, false)
  const readRow = messageFromRow({ id: MSG_ID, data: { ...message, read: true } })
  assert.equal(readRow.read, true)
})

test("file-array entries (bare AgentMessages) sanitize without a data wrapper", () => {
  const restored = sanitizeMessage(message)
  assert.deepEqual(restored, message)
  assert.equal(sanitizeMessage({ from: "a", to: "b", content: "hi" }), null)
})

test("messages sort newest first by timestamp", () => {
  const older = { ...message, id: "a", timestamp: "2026-01-01T00:00:00.000Z" }
  const newer = { ...message, id: "b", timestamp: "2026-02-01T00:00:00.000Z" }
  assert.equal(compareMessages(older, newer), 1)
  assert.equal(compareMessages(newer, older), -1)
  assert.equal(compareMessages(older, older), 0)
  assert.deepEqual(messagesFromRows([
    { id: "a", data: older },
    { id: "b", data: newer },
  ]).map((m) => m.id), ["b", "a"])
})

test("listMessages without Supabase env reads the JSON fallback, capped", async () => {
  const msgs = await listMessages(null, null, 5)
  assert.ok(Array.isArray(msgs))
  assert.ok(msgs.length <= 5)
  for (let i = 1; i < msgs.length; i += 1) {
    assert.ok(msgs[i - 1].timestamp >= msgs[i].timestamp)
  }
})

test("surplusIds returns everything past the cap, oldest-listed-last", () => {
  const ids = Array.from({ length: 505 }, (_, i) => `id-${i}`)
  const extra = surplusIds(ids, MAX_MESSAGES)
  assert.equal(MAX_MESSAGES, 500)
  assert.equal(extra.length, 5)
  assert.deepEqual(extra, ["id-500", "id-501", "id-502", "id-503", "id-504"])
  assert.deepEqual(surplusIds(ids.slice(0, 3)), [])
  assert.deepEqual(surplusIds(ids, 0), ids)
  assert.deepEqual(surplusIds(ids, -1), [])
})
