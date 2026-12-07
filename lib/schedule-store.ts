/**
 * Agent schedules persistence (migration 0024).
 *
 * One row per schedule in public.agent_schedules; the whole AgentSchedule object lives in
 * `data` jsonb and (workspace_id, id) is the identity. Every read and write is explicit about
 * the workspace, so callers must pass the caller's workspace id — nothing here falls back to
 * "the first workspace".
 *
 * This module is intentionally import-free at runtime (type-only imports are erased), so the
 * pure helpers can be unit-tested under `node --test` without resolving path aliases.
 * Callers supply the Supabase client: the session client for user requests (RLS applies) or
 * the service-role admin client for the tick (bypasses RLS to sweep every workspace).
 */

import type { SupabaseClient } from "@supabase/supabase-js"
import type { AgentSchedule } from "@/lib/schedules"

export const SCHEDULES_TABLE = "agent_schedules"

/** Columns read for one workspace's schedules. */
const SELECT = "id, data, updated_at"

export interface ScheduleRow {
  id: string
  data: AgentSchedule
  updated_at?: string
}

/** A schedule plus the workspace it belongs to (used by the multi-workspace tick). */
export interface WorkspaceSchedule {
  workspaceId: string
  schedule: AgentSchedule
}

/** True when the app has a Supabase URL + service-role key, i.e. the DB path is available. */
export function supabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
}

/** True when the error means migration 0024 has not been applied yet. */
export function isMissingSchedulesTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false
  if (error.code === "42P01" || error.code === "PGRST205") return true
  return /agent_schedules/i.test(error.message ?? "") && /does not exist|not find/i.test(error.message ?? "")
}

/**
 * Pure: the AgentSchedule out of a row. Rows written by this store always carry the full
 * object; anything that is not an object is treated as an empty schedule so a bad row can
 * never crash the tick.
 */
export function scheduleFromRow(row: { id?: unknown; data?: unknown } | null | undefined): AgentSchedule | null {
  if (!row) return null
  const data = row.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const obj = data as Partial<AgentSchedule>
  const id = typeof obj.id === "string" ? obj.id : typeof row.id === "string" ? row.id : ""
  if (!id) return null
  return { ...(obj as AgentSchedule), id }
}

/** Pure: rows -> schedules, dropping malformed rows. */
export function schedulesFromRows(rows: Array<{ id?: unknown; data?: unknown }> | null | undefined): AgentSchedule[] {
  const out: AgentSchedule[] = []
  for (const row of rows ?? []) {
    const schedule = scheduleFromRow(row)
    if (schedule) out.push(schedule)
  }
  return out
}

/** Pure: the insert/update payload for one schedule. */
export function scheduleRowValues(workspaceId: string, schedule: AgentSchedule): {
  workspace_id: string
  id: string
  data: AgentSchedule
  updated_at: string
} {
  if (!workspaceId) throw new Error("schedule store: workspaceId is required")
  if (!schedule.id) throw new Error("schedule store: schedule.id is required")
  return {
    workspace_id: workspaceId,
    id: schedule.id,
    data: schedule,
    updated_at: new Date().toISOString(),
  }
}

/** Pure: merge a patch onto the stored schedule, never letting the id or createdAt move. */
export function mergeSchedulePatch(current: AgentSchedule, patch: Partial<AgentSchedule>): AgentSchedule {
  const next: AgentSchedule = { ...current, ...patch, id: current.id, createdAt: current.createdAt }
  return next
}

/**
 * Pure: true when a patch changes when the schedule fires, so nextRunAt must be recalculated.
 * Mirrors the pre-0024 PATCH behavior (frequency / hour / dayOfWeek / enabled).
 */
export function changesScheduleTiming(patch: Partial<AgentSchedule>): boolean {
  return (
    patch.frequency !== undefined ||
    patch.hour !== undefined ||
    patch.dayOfWeek !== undefined ||
    patch.enabled !== undefined
  )
}

/** All of a workspace's schedules, most recently written first. */
export async function listSchedules(admin: SupabaseClient, workspaceId: string): Promise<AgentSchedule[]> {
  const { data, error } = await admin
    .from(SCHEDULES_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  return schedulesFromRows(data as Array<{ id?: unknown; data?: unknown }> | null)
}

/** Insert one schedule into a workspace. */
export async function insertSchedule(
  admin: SupabaseClient,
  workspaceId: string,
  schedule: AgentSchedule,
): Promise<AgentSchedule> {
  const { error } = await admin.from(SCHEDULES_TABLE).insert(scheduleRowValues(workspaceId, schedule))
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  return schedule
}

/** Read one schedule scoped to (workspaceId, id); null when it does not exist there. */
export async function getSchedule(
  admin: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<AgentSchedule | null> {
  const { data, error } = await admin
    .from(SCHEDULES_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle()
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  return scheduleFromRow(data as { id?: unknown; data?: unknown } | null)
}

/**
 * Merge `patch` onto the stored schedule and write it back. Returns the updated schedule, or
 * null when no row matches (workspaceId, id). Callers that change timing are responsible for
 * putting the recalculated nextRunAt in the patch.
 */
export async function updateSchedule(
  admin: SupabaseClient,
  workspaceId: string,
  id: string,
  patch: Partial<AgentSchedule>,
): Promise<AgentSchedule | null> {
  const current = await getSchedule(admin, workspaceId, id)
  if (!current) return null
  const next = mergeSchedulePatch(current, patch)
  const { error } = await admin
    .from(SCHEDULES_TABLE)
    .update(scheduleRowValues(workspaceId, next))
    .eq("workspace_id", workspaceId)
    .eq("id", id)
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  return next
}

/** Delete one schedule scoped to (workspaceId, id). False when nothing matched. */
export async function deleteSchedule(admin: SupabaseClient, workspaceId: string, id: string): Promise<boolean> {
  const { data, error } = await admin
    .from(SCHEDULES_TABLE)
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .select("id")
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  return (data ?? []).length > 0
}

/**
 * Every schedule in every workspace, tagged with its workspace. Used only by the tick, which
 * runs with the service-role client. Ordered by workspace so a sweep is deterministic.
 */
export async function listAllSchedules(admin: SupabaseClient): Promise<WorkspaceSchedule[]> {
  const { data, error } = await admin
    .from(SCHEDULES_TABLE)
    .select("workspace_id, id, data")
    .order("workspace_id")
    .order("updated_at", { ascending: false })
  if (error) throw new Error(`agent_schedules: ${error.message}`)
  const rows = (data ?? []) as Array<{ workspace_id?: unknown; id?: unknown; data?: unknown }>
  const out: WorkspaceSchedule[] = []
  for (const row of rows) {
    const workspaceId = typeof row.workspace_id === "string" ? row.workspace_id : ""
    const schedule = scheduleFromRow(row)
    if (workspaceId && schedule) out.push({ workspaceId, schedule })
  }
  return out
}
