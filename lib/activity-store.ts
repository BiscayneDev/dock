/**
 * Activity feed persistence (migration 0026).
 *
 * One row per entry in public.activity; the whole ActivityEntry lives in `data` jsonb and
 * (workspace_id, id) is the identity. Every DB call is explicit about the workspace.
 *
 * Each workspace is trimmed to its newest `MAX_ACTIVITY_ENTRIES` rows after a write. The
 * pre-0026 JSON file behavior is kept for local dev / deploys without Supabase via the
 * `*ForContext` helpers.
 *
 * Free of runtime path-alias imports so the pure helpers unit-test under `node --test`.
 */

import { readFile, writeFile } from "fs/promises"
import { join } from "path"
import { randomUUID } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"

export const ACTIVITY_TABLE = "activity"
export const MAX_ACTIVITY_ENTRIES = 200

const DATA_PATH = join(process.cwd(), "data", "activity.json")
const SELECT = "id, data, created_at"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ActivityEntry {
  id: string
  taskId: string
  taskTitle: string
  agent: string
  action: "started" | "completed" | "reviewed"
  summary?: string
  timestamp: string
}

/** The workspace a DB-backed call is scoped to. */
export interface ActivityContext {
  workspaceId?: string | null
}

/** True when the app has a Supabase URL + service-role key, i.e. the DB path is available. */
export function supabaseActivityEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
}

/** The workspace a DB-backed call is scoped to, or null to use the JSON fallback. */
export function activityWorkspaceId(
  ctx: ActivityContext | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!supabaseActivityEnabled(env)) return null
  const workspaceId = ctx?.workspaceId
  if (typeof workspaceId !== "string" || workspaceId.length === 0) return null
  return workspaceId
}

/** Pure: a UUID for the row id; non-UUID client ids are replaced rather than rejected. */
export function normalizeActivityId(id: unknown): string {
  return typeof id === "string" && UUID.test(id) ? id : randomUUID()
}

/** Pure: the ActivityEntry out of a row; null when `data` is not an object or no id is present. */
export function activityFromRow(
  row: { id?: unknown; data?: unknown } | null | undefined,
): ActivityEntry | null {
  if (!row) return null
  const data = row.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const obj = data as Partial<ActivityEntry>
  const id = typeof obj.id === "string" && obj.id ? obj.id : typeof row.id === "string" ? row.id : ""
  if (!id) return null
  return { ...(obj as ActivityEntry), id }
}

/** Pure: rows -> entries, dropping malformed rows and preserving row order. */
export function activitiesFromRows(
  rows: Array<{ id?: unknown; data?: unknown }> | null | undefined,
): ActivityEntry[] {
  const out: ActivityEntry[] = []
  for (const row of rows ?? []) {
    const entry = activityFromRow(row)
    if (entry) out.push(entry)
  }
  return out
}

/** Pure: the insert payload for one entry. */
export function activityRowValues(
  workspaceId: string,
  entry: ActivityEntry,
): { workspace_id: string; id: string; data: ActivityEntry; created_at: string } {
  if (!workspaceId) throw new Error("activity store: workspaceId is required")
  if (!entry.id) throw new Error("activity store: entry.id is required")
  const id = normalizeActivityId(entry.id)
  return {
    workspace_id: workspaceId,
    id,
    data: { ...entry, id },
    created_at: entry.timestamp,
  }
}

/** Pure: newest-first by timestamp (the old feed's ordering). */
export function sortActivityEntries(entries: ActivityEntry[]): ActivityEntry[] {
  return entries.slice().sort((a, b) => (b.timestamp > a.timestamp ? 1 : -1))
}

/** Pure: newest `max` entries, newest first. */
export function trimActivityEntries(
  entries: ActivityEntry[],
  max: number = MAX_ACTIVITY_ENTRIES,
): ActivityEntry[] {
  return sortActivityEntries(entries).slice(0, max)
}

// ---------------------------------------------------------------------------
// JSON fallback (pre-0026 behavior)
// ---------------------------------------------------------------------------

async function readActivityFromFile(): Promise<ActivityEntry[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    return JSON.parse(raw) as ActivityEntry[]
  } catch {
    return []
  }
}

async function writeActivityToFile(entries: ActivityEntry[]): Promise<void> {
  await writeFile(DATA_PATH, JSON.stringify(entries, null, 2), "utf-8")
}

// ---------------------------------------------------------------------------
// DB primitives
// ---------------------------------------------------------------------------

async function admin(): Promise<SupabaseClient> {
  const { adminClient } = await import("@/lib/tenancy")
  return adminClient()
}

/** Newest entries for a workspace, capped at `limit`. */
export async function listActivity(
  adminClient: SupabaseClient,
  workspaceId: string,
  limit = 50,
): Promise<ActivityEntry[]> {
  const capped = Math.min(Math.max(1, Math.floor(limit) || 50), MAX_ACTIVITY_ENTRIES)
  const { data, error } = await adminClient
    .from(ACTIVITY_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(capped)
  if (error) throw new Error(`activity: ${error.message}`)
  return activitiesFromRows(data as Array<{ id?: unknown; data?: unknown }> | null)
}

/** Delete everything past the newest `MAX_ACTIVITY_ENTRIES` rows for a workspace. */
async function trimActivity(
  adminClient: SupabaseClient,
  workspaceId: string,
): Promise<void> {
  const { data, error } = await adminClient
    .from(ACTIVITY_TABLE)
    .select("id")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .range(MAX_ACTIVITY_ENTRIES, MAX_ACTIVITY_ENTRIES + 999)
  if (error) throw new Error(`activity: ${error.message}`)
  const ids = ((data ?? []) as Array<{ id?: unknown }>)
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string")
  if (ids.length === 0) return
  const { error: deleteError } = await adminClient
    .from(ACTIVITY_TABLE)
    .delete()
    .eq("workspace_id", workspaceId)
    .in("id", ids)
  if (deleteError) throw new Error(`activity: ${deleteError.message}`)
}

/** Append one entry to a workspace and trim the feed. Returns the stored entry. */
export async function appendActivity(
  adminClient: SupabaseClient,
  workspaceId: string,
  entry: ActivityEntry,
): Promise<ActivityEntry> {
  const values = activityRowValues(workspaceId, entry)
  const { error } = await adminClient.from(ACTIVITY_TABLE).insert(values)
  if (error) throw new Error(`activity: ${error.message}`)
  await trimActivity(adminClient, workspaceId)
  return { ...entry, id: values.id }
}

// ---------------------------------------------------------------------------
// Context-aware helpers — Supabase when configured and scoped, JSON file otherwise
// ---------------------------------------------------------------------------

/** List activity for the caller's workspace, falling back to data/activity.json. */
export async function listActivityForContext(
  ctx: ActivityContext | null | undefined,
  limit = 50,
): Promise<ActivityEntry[]> {
  const workspaceId = activityWorkspaceId(ctx)
  if (!workspaceId) {
    const entries = await readActivityFromFile()
    return sortActivityEntries(entries).slice(0, Math.max(1, Math.floor(limit) || 50))
  }
  return listActivity(await admin(), workspaceId, limit)
}

/** Append one entry for the caller's workspace, falling back to data/activity.json. */
export async function appendActivityForContext(
  ctx: ActivityContext | null | undefined,
  entry: ActivityEntry,
): Promise<ActivityEntry> {
  const workspaceId = activityWorkspaceId(ctx)
  if (!workspaceId) {
    const existing = await readActivityFromFile()
    existing.push(entry)
    await writeActivityToFile(trimActivityEntries(existing))
    return entry
  }
  return appendActivity(await admin(), workspaceId, entry)
}
