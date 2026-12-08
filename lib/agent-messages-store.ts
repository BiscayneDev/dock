/**
 * Agent message persistence (migration 0027).
 *
 * One row per message in public.agent_messages; the whole AgentMessage object lives in `data`
 * jsonb and (workspace_id, id) is the identity. The stream used to be data/messages.json, which
 * was per-instance and therefore empty in the cloud.
 *
 * Callers supply the Supabase client (the service-role admin client in practice). When Supabase
 * is not configured — or the caller has no workspace — the store falls back to the original
 * data/messages.json file so local dev keeps working unchanged.
 *
 * This module imports nothing at runtime beyond Node builtins (the Supabase import is type-only),
 * so its pure helpers can be unit-tested under `node --test` without resolving path aliases.
 */

import { randomUUID } from "crypto"
import { mkdir, readFile, writeFile } from "fs/promises"
import { dirname, join } from "path"
import type { SupabaseClient } from "@supabase/supabase-js"

export const AGENT_MESSAGES_TABLE = "agent_messages"

/** Hard cap on retained messages per workspace; the oldest are trimmed on insert. */
export const MAX_MESSAGES = 500

const DATA_PATH = join(process.cwd(), "data", "messages.json")
const SELECT = "id, data, created_at"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AgentMessage {
  id: string
  from: string
  to: string
  content: string
  type: "delegation" | "report" | "question" | "alert" | "handoff"
  taskId?: string
  taskTitle?: string
  timestamp: string
  read: boolean
}

export interface AgentMessageRow {
  workspace_id?: string
  id: string
  data: AgentMessage
  created_at?: string
}

/** True when the app has a Supabase URL + service-role key, i.e. the DB path is available. */
export function supabaseMessagesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
}

/** The workspace to scope a call to, or null for the JSON file fallback. */
export function messagesWorkspaceId(
  workspaceId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!supabaseMessagesEnabled(env)) return null
  if (typeof workspaceId !== "string" || workspaceId.length === 0) return null
  return workspaceId
}

/** A stable uuid for a message id; anything that is not a uuid is replaced. */
export function normalizeMessageId(id: unknown): string {
  return typeof id === "string" && UUID.test(id) ? id : randomUUID()
}

/** Pure: coerce an unknown AgentMessage-shaped value, or null when it is not one. */
export function sanitizeMessage(value: unknown, fallbackId?: unknown): AgentMessage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const obj = value as Partial<AgentMessage>
  if (typeof obj.from !== "string" || typeof obj.to !== "string" || typeof obj.content !== "string") {
    return null
  }
  const id =
    typeof obj.id === "string" && obj.id
      ? obj.id
      : typeof fallbackId === "string"
        ? fallbackId
        : ""
  if (!id) return null
  return {
    id,
    from: obj.from,
    to: obj.to,
    content: obj.content,
    type: obj.type ?? "report",
    ...(typeof obj.taskId === "string" ? { taskId: obj.taskId } : {}),
    ...(typeof obj.taskTitle === "string" ? { taskTitle: obj.taskTitle } : {}),
    timestamp: typeof obj.timestamp === "string" ? obj.timestamp : new Date(0).toISOString(),
    read: obj.read === true,
  }
}

/** Pure: the AgentMessage out of a row, or null for a malformed row. */
export function messageFromRow(
  row: { id?: unknown; data?: unknown } | null | undefined,
): AgentMessage | null {
  if (!row) return null
  return sanitizeMessage(row.data, row.id)
}

/** Pure: rows -> messages, dropping malformed rows, newest first. */
export function messagesFromRows(
  rows: Array<{ id?: unknown; data?: unknown }> | null | undefined,
): AgentMessage[] {
  const out: AgentMessage[] = []
  for (const row of rows ?? []) {
    const message = messageFromRow(row)
    if (message) out.push(message)
  }
  return out.sort(compareMessages)
}

/** Pure: the insert payload for one message. `data` is the whole AgentMessage. */
export function toMessageRow(
  workspaceId: string,
  message: AgentMessage,
): { workspace_id: string; id: string; data: AgentMessage } {
  if (!workspaceId) throw new Error("agent_messages: workspaceId is required")
  const id = normalizeMessageId(message.id)
  return { workspace_id: workspaceId, id, data: { ...message, id } }
}

/** Pure: ids ordered newest-first -> the ids past `max` that must be deleted. */
export function surplusIds(ids: readonly string[], max: number = MAX_MESSAGES): string[] {
  if (!Number.isFinite(max) || max < 0) return []
  return ids.slice(max)
}

/** Pure: compare by timestamp, newest first. */
export function compareMessages(a: AgentMessage, b: AgentMessage): number {
  return a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0
}

// ── JSON file fallback (no Supabase env) ─────────────────────────────────────

async function readFileMessages(): Promise<AgentMessage[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: AgentMessage[] = []
    for (const entry of parsed) {
      const message = sanitizeMessage(entry)
      if (message) out.push(message)
    }
    return out.sort(compareMessages)
  } catch {
    return []
  }
}

async function writeFileMessages(messages: AgentMessage[]): Promise<void> {
  await mkdir(dirname(DATA_PATH), { recursive: true })
  const trimmed = [...messages].sort(compareMessages).slice(0, MAX_MESSAGES)
  await writeFile(DATA_PATH, JSON.stringify(trimmed, null, 2), "utf-8")
}

// ── Public API ───────────────────────────────────────────────────────────────

/** A workspace's latest messages, newest first (at most `limit`, capped at MAX_MESSAGES). */
export async function listMessages(
  admin: SupabaseClient | null,
  workspaceId: string | null,
  limit: number = MAX_MESSAGES,
): Promise<AgentMessage[]> {
  const capped = Math.min(Math.max(1, Math.floor(limit) || MAX_MESSAGES), MAX_MESSAGES)
  const scoped = messagesWorkspaceId(workspaceId)
  if (!scoped || !admin) {
    return (await readFileMessages()).sort(compareMessages).slice(0, capped)
  }

  const { data, error } = await admin
    .from(AGENT_MESSAGES_TABLE)
    .select(SELECT)
    .eq("workspace_id", scoped)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(capped)

  if (error) throw new Error(`agent_messages list failed: ${error.message}`)
  return messagesFromRows(data as Array<{ id?: unknown; data?: unknown }> | null)
}

/**
 * Insert one message for a workspace and trim the stream back to MAX_MESSAGES rows.
 * Returns the stored message (its id may be a freshly generated uuid when the caller's was not).
 */
export async function insertMessage(
  admin: SupabaseClient | null,
  workspaceId: string | null,
  message: AgentMessage,
): Promise<AgentMessage> {
  const scoped = messagesWorkspaceId(workspaceId)
  const id = normalizeMessageId(message.id)
  const stored: AgentMessage = { ...message, id }

  if (!scoped || !admin) {
    const existing = await readFileMessages()
    const without = existing.filter((m) => m.id !== id)
    await writeFileMessages([...without, stored])
    return stored
  }

  const row = toMessageRow(scoped, stored)
  // Upsert on (workspace_id, id) so an activation retry cannot fail on a duplicate message id.
  const { error } = await admin
    .from(AGENT_MESSAGES_TABLE)
    .upsert(row, { onConflict: "workspace_id,id" })
  if (error) throw new Error(`agent_messages insert failed: ${error.message}`)

  // Keep at most MAX_MESSAGES rows per workspace: list newest-first and drop the tail.
  const { data: surplus, error: surplusError } = await admin
    .from(AGENT_MESSAGES_TABLE)
    .select("id")
    .eq("workspace_id", scoped)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(MAX_MESSAGES, MAX_MESSAGES * 2 - 1)

  if (!surplusError && surplus && surplus.length > 0) {
    const ids = (surplus as Array<{ id?: unknown }>)
      .map((r) => (typeof r.id === "string" ? r.id : ""))
      .filter(Boolean)
    if (ids.length > 0) {
      await admin.from(AGENT_MESSAGES_TABLE).delete().eq("workspace_id", scoped).in("id", ids)
    }
  }

  return stored
}

/** Mark one message read. Returns the updated message, or null when it is not there. */
export async function markRead(
  admin: SupabaseClient | null,
  workspaceId: string | null,
  id: string,
): Promise<AgentMessage | null> {
  if (!id) return null
  const scoped = messagesWorkspaceId(workspaceId)

  if (!scoped || !admin) {
    const messages = await readFileMessages()
    const current = messages.find((m) => m.id === id)
    if (!current) return null
    const next: AgentMessage = { ...current, read: true }
    await writeFileMessages(messages.map((m) => (m.id === id ? next : m)))
    return next
  }

  const { data: row, error: readError } = await admin
    .from(AGENT_MESSAGES_TABLE)
    .select(SELECT)
    .eq("workspace_id", scoped)
    .eq("id", id)
    .maybeSingle()
  if (readError) throw new Error(`agent_messages read failed: ${readError.message}`)
  const current = messageFromRow(row as { id?: unknown; data?: unknown } | null)
  if (!current) return null

  const next: AgentMessage = { ...current, read: true }
  const { error } = await admin
    .from(AGENT_MESSAGES_TABLE)
    .update({ data: next })
    .eq("workspace_id", scoped)
    .eq("id", id)
  if (error) throw new Error(`agent_messages update failed: ${error.message}`)
  return next
}

/** Delete every message in a workspace. */
export async function deleteAll(
  admin: SupabaseClient | null,
  workspaceId: string | null,
): Promise<void> {
  const scoped = messagesWorkspaceId(workspaceId)
  if (!scoped || !admin) {
    await writeFileMessages([])
    return
  }
  const { error } = await admin.from(AGENT_MESSAGES_TABLE).delete().eq("workspace_id", scoped)
  if (error) throw new Error(`agent_messages delete failed: ${error.message}`)
}
