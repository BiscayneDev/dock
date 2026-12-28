import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { isReportId, parseReport, REPORT_PREFIX, type ExternalReport } from "./external-report.ts"
import type { AuthenticatedAgentToken } from "./agent-token-auth"
import { readFile, writeFile } from "fs/promises"
import { join } from "path"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Task } from "@/lib/tasks"

// Tasks live in Supabase (migration 0023) when it is configured and we know the workspace.
// Local dev without Supabase keeps the original data/tasks.json + Vercel KV behavior, and a
// signed-out / workspace-less context never touches the DB.
//
// Every exported write throws on failure: the route must surface an error instead of
// pretending the task was saved.

const DATA_PATH = join(process.cwd(), "data", "tasks.json")

// Workspace-scoped memory fallback for non-owner accounts when KV is absent.
const nonOwnerWorkspaceTasks = new Map<string, Task[]>()

export interface TasksContext {
  workspaceId?: string | null
  isOwner?: boolean
}

export type TasksStoreMode = "supabase" | "file"

/** True when the server has a service-role Supabase client available. */
export function supabaseTasksEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
}

/** The workspace a DB-backed call is scoped to, or null to use the file/KV fallback. */
export function tasksWorkspaceId(
  ctx: TasksContext | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!supabaseTasksEnabled(env)) return null
  const workspaceId = ctx?.workspaceId
  if (typeof workspaceId !== "string" || workspaceId.length === 0) return null
  return workspaceId
}

export function tasksStoreMode(
  ctx: TasksContext | null | undefined,
  env: Record<string, string | undefined> = process.env,
): TasksStoreMode {
  return tasksWorkspaceId(ctx, env) ? "supabase" : "file"
}

/** Row shape of public.tasks. */
export interface TaskRow {
  workspace_id: string
  id: string
  data: Task
  created_at?: string
  updated_at?: string
}

/** Build the insert/update payload for a task. `data` is the whole Task. */
export function toTaskRow(workspaceId: string, task: Task): TaskRow {
  return {
    workspace_id: workspaceId,
    id: task.id,
    data: task,
    updated_at: task.updatedAt,
  }
}

/** Read a Task back out of a row; tolerates a jsonb column returned as a string. */
export function fromTaskRow(row: { data: unknown }): Task {
  const data = typeof row.data === "string" ? (JSON.parse(row.data) as Task) : (row.data as Task)
  return data
}

async function readTasksFromFile(): Promise<Task[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    return JSON.parse(raw) as Task[]
  } catch {
    return []
  }
}

async function writeTasksToFile(tasks: Task[]): Promise<void> {
  await writeFile(DATA_PATH, JSON.stringify(tasks, null, 2), "utf-8")
}

/**
 * Original workspace-scoped reader, kept for existing callers. Unchanged behavior: file/KV for
 * the owner (or no context), isolated KV/memory for a non-owner workspace.
 */
export async function readTasksForContext(ctx: TasksContext | null): Promise<Task[]> {
  // Never expose single-owner file/KV tasks to a non-owner workspace.
  if (ctx && !ctx.isOwner) {
    if (process.env.KV_REST_API_URL) {
      try {
        const { kv } = await import("@vercel/kv")
        const scoped = await kv.get<Task[]>(`tasks:${ctx.workspaceId}`)
        return scoped ?? []
      } catch {
        // fall through to isolated memory
      }
    }
    return nonOwnerWorkspaceTasks.get(ctx.workspaceId ?? "") ?? []
  }

  if (process.env.KV_REST_API_URL) {
    try {
      const { kv } = await import("@vercel/kv")
      const tasks = await kv.get<Task[]>("tasks")
      return tasks ?? []
    } catch {
      // fall through to file
    }
  }
  return readTasksFromFile()
}

/**
 * Original whole-list writer, kept for existing callers. Unchanged behavior.
 */
export async function writeTasksForContext(
  ctx: TasksContext | null,
  tasks: Task[],
): Promise<void> {
  if (ctx && !ctx.isOwner) {
    if (process.env.KV_REST_API_URL) {
      try {
        const { kv } = await import("@vercel/kv")
        await kv.set(`tasks:${ctx.workspaceId}`, tasks)
        return
      } catch {
        // fall through to isolated memory
      }
    }
    nonOwnerWorkspaceTasks.set(ctx.workspaceId ?? "", tasks)
    return
  }

  if (process.env.KV_REST_API_URL) {
    try {
      const { kv } = await import("@vercel/kv")
      await kv.set("tasks", tasks)
      return
    } catch {
      // fall through to file
    }
  }
  await writeTasksToFile(tasks)
}

async function admin(): Promise<SupabaseClient> {
  const { adminClient } = await import("@/lib/tenancy")
  return adminClient()
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex")

function reportCard(evidence: ExternalReport, client: string, project: string, date: string): Task {
  return {
    id: REPORT_PREFIX + sha(evidence.prUrl), title: evidence.title, column: "in-review",
    assignee: "unassigned", priority: "medium", tags: [], createdAt: date, updatedAt: date,
    externalReport: { evidence, client, project },
  }
}

// Use the existing workspace PK directly. No update, local fallback, planning,
// activity write or run. A deleted or edited task is not an audit receipt.
export async function reportExternalPr(
  db: SupabaseClient, token: AuthenticatedAgentToken, input: unknown,
) {
  const evidence = parseReport(input)
  if (!evidence) throw Error("Expected title, projectId, canonical GitHub pull request URL and full commit SHA")
  const { workspaceId, createdBy, id } = token
  if (!createdBy || !id || token.scopes.length !== 1 || token.scopes[0] !== "report") throw Error("Report-only token required")
  const project = await db.from("projects").select("name")
    .eq("workspace_id", workspaceId).eq("id", evidence.projectId).maybeSingle()
  if (project.error || !project.data) throw Error("Project unavailable")
  const client = token.label.slice(0, 80)
  const task = reportCard(evidence, client, project.data.name, new Date().toISOString())
  const reporter = sha(JSON.stringify([workspaceId, createdBy, id]))
  const row = toTaskRow(workspaceId, task)
  const { error } = await db.from("tasks").insert({ ...row, data: { ...task, reporter } })
  if (error) {
    if (error.code !== "23505") throw Error("Report not confirmed. Retry only with identical input.")
    const prior = await db.from("tasks").select("data").eq("workspace_id", workspaceId).eq("id", task.id).maybeSingle()
    const saved = prior.data?.data
    // Preserve the original project name snapshot if the project was renamed.
    if (prior.error || typeof saved?.createdAt !== "string" || typeof saved?.externalReport?.project !== "string" ||
        !isDeepStrictEqual(saved, { ...reportCard(evidence, client, saved.externalReport.project, saved.createdAt), reporter })) {
      throw Error("Report conflict. Check the Board. No task was replaced.")
    }
  }
  return { taskId: task.id, status: "reported", verification: "unverified", replay: !!error, location: "/work?tab=board" }
}

function boardTasks(rows: { id: string; data: unknown }[], reports: boolean): Task[] {
  return rows.flatMap(row => {
    if (!isReportId(row.id)) {
      const task = fromTaskRow(row)
      return isReportId(task.id) ? [] : [task]
    }
    if (!reports) return []
    const stored = row.data as Task
    const report = stored?.externalReport
    const evidence = parseReport(report?.evidence)
    if (!evidence || typeof report?.client !== "string" || typeof report.project !== "string" ||
        typeof stored.createdAt !== "string") return []
    // Rebuild a read-only projection from the row PK, ignoring mutable actions, status and URLs.
    const card = reportCard(evidence, report.client.slice(0, 80), report.project.slice(0, 80), stored.createdAt)
    return card.id === row.id ? [card] : []
  })
}

export async function listTasksForContext(ctx: TasksContext | null, reports = false): Promise<Task[]> {
  const workspaceId = tasksWorkspaceId(ctx)
  if (!workspaceId) return readTasksForContext(ctx)

  const { data, error } = await (await admin())
    .from("tasks")
    .select("id, data, updated_at")
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: true })

  if (error) throw new Error(`tasks list failed: ${error.message}`)
  return boardTasks(data ?? [], reports)
}

export async function getTaskForContext(ctx: TasksContext | null, id: string): Promise<Task | null> {
  if (isReportId(id)) return null
  const workspaceId = tasksWorkspaceId(ctx)
  if (!workspaceId) {
    const tasks = await readTasksForContext(ctx)
    return tasks.find((t) => t.id === id) ?? null
  }

  const { data, error } = await (await admin())
    .from("tasks")
    .select("data")
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle()

  if (error) throw new Error(`tasks read failed: ${error.message}`)
  if (!data) return null
  return fromTaskRow(data as { data: unknown })
}

export async function createTaskForContext(
  ctx: TasksContext | null,
  task: Task,
): Promise<Task> {
  if (isReportId(task.id)) throw Error("Reserved task ID")
  const workspaceId = tasksWorkspaceId(ctx)
  if (!workspaceId) {
    const tasks = await readTasksForContext(ctx)
    await writeTasksForContext(ctx, [...tasks, task])
    return task
  }

  const { error } = await (await admin()).from("tasks").insert(toTaskRow(workspaceId, task))
  if (error) throw new Error(`tasks insert failed: ${error.message}`)
  return task
}

/**
 * Replace one task. Returns the saved task, or null when no such row exists in the workspace
 * (the route turns that into a 404). Throws when the write itself fails.
 */
export async function updateTaskForContext(
  ctx: TasksContext | null,
  id: string,
  task: Task,
): Promise<Task | null> {
  if (isReportId(id) || isReportId(task.id)) return null
  const workspaceId = tasksWorkspaceId(ctx)
  if (!workspaceId) {
    const tasks = await readTasksForContext(ctx)
    const index = tasks.findIndex((t) => t.id === id)
    if (index === -1) return null
    const updated = tasks.map((t, i) => (i === index ? task : t))
    await writeTasksForContext(ctx, updated)
    return task
  }

  const { data, error } = await (await admin())
    .from("tasks")
    .update({ data: task, updated_at: task.updatedAt })
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .select("data")
    .maybeSingle()

  if (error) throw new Error(`tasks update failed: ${error.message}`)
  if (!data) return null
  return fromTaskRow(data as { data: unknown })
}

/** Delete one task. Returns false when the row did not exist. Throws when the delete fails. */
export async function deleteTaskForContext(ctx: TasksContext | null, id: string): Promise<boolean> {
  if (isReportId(id)) return false
  const workspaceId = tasksWorkspaceId(ctx)
  if (!workspaceId) {
    const tasks = await readTasksForContext(ctx)
    if (!tasks.some((t) => t.id === id)) return false
    await writeTasksForContext(ctx, tasks.filter((t) => t.id !== id))
    return true
  }

  const { data, error } = await (await admin())
    .from("tasks")
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .select("id")
    .maybeSingle()

  if (error) throw new Error(`tasks delete failed: ${error.message}`)
  return Boolean(data)
}
