/**
 * Goals persistence (migration 0025).
 *
 * One row per goal in public.goals; the whole Goal object lives in `data` jsonb and
 * (workspace_id, id) is the identity. Every DB call is explicit about the workspace, so callers
 * must pass the caller's workspace; nothing here falls back to "the first workspace".
 *
 * The store keeps the pre-0025 JSON file behavior for local dev / deploys without Supabase:
 * when `supabaseGoalsEnabled()` is false (or the caller has no workspace), the `*ForContext`
 * helpers read and write data/goals.json exactly as before.
 *
 * This module is intentionally free of runtime path-alias imports (type-only imports are
 * erased and `adminClient` is loaded lazily), so the pure helpers can be unit-tested under
 * `node --test` without resolving aliases.
 */

import { readFile, writeFile } from "fs/promises"
import { join } from "path"
import type { SupabaseClient } from "@supabase/supabase-js"

export const GOALS_TABLE = "goals"

const DATA_PATH = join(process.cwd(), "data", "goals.json")
const SELECT = "id, data, updated_at"

export interface Goal {
  id: string
  title: string
  description?: string
  status: "active" | "completed" | "paused"
  priority: "high" | "medium" | "low"
  assignedTo?: string
  createdAt?: string
  taskIds: string[]
}

/** The workspace a DB-backed call is scoped to. Mirrors TasksContext, minus owner semantics. */
export interface GoalsContext {
  workspaceId?: string | null
}

/** True when the app has a Supabase URL + service-role key, i.e. the DB path is available. */
export function supabaseGoalsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
}

/** The workspace a DB-backed call is scoped to, or null to use the JSON fallback. */
export function goalsWorkspaceId(
  ctx: GoalsContext | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!supabaseGoalsEnabled(env)) return null
  const workspaceId = ctx?.workspaceId
  if (typeof workspaceId !== "string" || workspaceId.length === 0) return null
  return workspaceId
}

/** Pure: the Goal out of a row; null when `data` is not an object or no id is present. */
export function goalFromRow(row: { id?: unknown; data?: unknown } | null | undefined): Goal | null {
  if (!row) return null
  const data = row.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const obj = data as Partial<Goal>
  const id = typeof obj.id === "string" && obj.id ? obj.id : typeof row.id === "string" ? row.id : ""
  if (!id) return null
  return { ...(obj as Goal), id, taskIds: Array.isArray(obj.taskIds) ? obj.taskIds : [] }
}

/** Pure: rows -> goals, dropping malformed rows and preserving order. */
export function goalsFromRows(
  rows: Array<{ id?: unknown; data?: unknown }> | null | undefined,
): Goal[] {
  const out: Goal[] = []
  for (const row of rows ?? []) {
    const goal = goalFromRow(row)
    if (goal) out.push(goal)
  }
  return out
}

/** Pure: the insert/update payload for one goal. */
export function goalRowValues(
  workspaceId: string,
  goal: Goal,
): { workspace_id: string; id: string; data: Goal; updated_at: string } {
  if (!workspaceId) throw new Error("goals store: workspaceId is required")
  if (!goal.id) throw new Error("goals store: goal.id is required")
  return {
    workspace_id: workspaceId,
    id: goal.id,
    data: { ...goal, taskIds: goal.taskIds ?? [] },
    updated_at: new Date().toISOString(),
  }
}

/** Pure: merge a patch onto a stored goal, pinning the id (same shape as the old PATCH). */
export function mergeGoalPatch(current: Goal, patch: Partial<Goal>): Goal {
  return { ...current, ...patch, id: current.id, taskIds: patch.taskIds ?? current.taskIds }
}

// ---------------------------------------------------------------------------
// JSON fallback (pre-0025 behavior)
// ---------------------------------------------------------------------------

async function readGoalsFromFile(): Promise<Goal[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    const goals = JSON.parse(raw) as Goal[]
    return goals.map((g) => ({ ...g, taskIds: g.taskIds ?? [] }))
  } catch {
    return []
  }
}

async function writeGoalsToFile(goals: Goal[]): Promise<void> {
  await writeFile(DATA_PATH, JSON.stringify(goals, null, 2), "utf-8")
}

// ---------------------------------------------------------------------------
// DB primitives — callers supply the client (session for RLS, service role for scoped sweeps)
// ---------------------------------------------------------------------------

async function admin(): Promise<SupabaseClient> {
  const { adminClient } = await import("@/lib/tenancy")
  return adminClient()
}

/** All of a workspace's goals, most recently updated first. */
export async function listGoals(adminClient: SupabaseClient, workspaceId: string): Promise<Goal[]> {
  const { data, error } = await adminClient
    .from(GOALS_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
  if (error) throw new Error(`goals: ${error.message}`)
  return goalsFromRows(data as Array<{ id?: unknown; data?: unknown }> | null)
}

/** One goal scoped to (workspaceId, id); null when it does not exist there. */
export async function getGoal(
  adminClient: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<Goal | null> {
  const { data, error } = await adminClient
    .from(GOALS_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle()
  if (error) throw new Error(`goals: ${error.message}`)
  return goalFromRow(data as { id?: unknown; data?: unknown } | null)
}

/** Insert or replace one goal in a workspace. Returns the stored goal. */
export async function upsertGoal(
  adminClient: SupabaseClient,
  workspaceId: string,
  goal: Goal,
): Promise<Goal> {
  const { error } = await adminClient
    .from(GOALS_TABLE)
    .upsert(goalRowValues(workspaceId, goal), { onConflict: "workspace_id,id" })
  if (error) throw new Error(`goals: ${error.message}`)
  return goal
}

/** Delete one goal scoped to (workspaceId, id). False when nothing matched. */
export async function deleteGoal(
  adminClient: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  const { data, error } = await adminClient
    .from(GOALS_TABLE)
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .select("id")
  if (error) throw new Error(`goals: ${error.message}`)
  return (data ?? []).length > 0
}

// ---------------------------------------------------------------------------
// Context-aware helpers — Supabase when configured and scoped, JSON file otherwise
// ---------------------------------------------------------------------------

/** List goals for the caller's workspace, falling back to data/goals.json. */
export async function listGoalsForContext(ctx: GoalsContext | null | undefined): Promise<Goal[]> {
  const workspaceId = goalsWorkspaceId(ctx)
  if (!workspaceId) return readGoalsFromFile()
  return listGoals(await admin(), workspaceId)
}

/** Read one goal for the caller's workspace, falling back to data/goals.json. */
export async function getGoalForContext(
  ctx: GoalsContext | null | undefined,
  id: string,
): Promise<Goal | null> {
  const workspaceId = goalsWorkspaceId(ctx)
  if (!workspaceId) {
    const goals = await readGoalsFromFile()
    return goals.find((g) => g.id === id) ?? null
  }
  return getGoal(await admin(), workspaceId, id)
}

/** Insert or replace one goal for the caller's workspace, falling back to data/goals.json. */
export async function upsertGoalForContext(
  ctx: GoalsContext | null | undefined,
  goal: Goal,
): Promise<Goal> {
  const workspaceId = goalsWorkspaceId(ctx)
  if (!workspaceId) {
    const goals = await readGoalsFromFile()
    const index = goals.findIndex((g) => g.id === goal.id)
    if (index === -1) goals.push(goal)
    else goals[index] = goal
    await writeGoalsToFile(goals)
    return goal
  }
  return upsertGoal(await admin(), workspaceId, goal)
}

/** Delete one goal for the caller's workspace, falling back to data/goals.json. */
export async function deleteGoalForContext(
  ctx: GoalsContext | null | undefined,
  id: string,
): Promise<boolean> {
  const workspaceId = goalsWorkspaceId(ctx)
  if (!workspaceId) {
    const goals = await readGoalsFromFile()
    const filtered = goals.filter((g) => g.id !== id)
    if (filtered.length === goals.length) return false
    await writeGoalsToFile(filtered)
    return true
  }
  return deleteGoal(await admin(), workspaceId, id)
}
