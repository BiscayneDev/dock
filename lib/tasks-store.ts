import { readFile, writeFile } from "fs/promises"
import { join } from "path"
import type { Task } from "@/lib/tasks"

const DATA_PATH = join(process.cwd(), "data", "tasks.json")

// Workspace-scoped memory fallback for non-owner accounts when KV is absent.
const nonOwnerWorkspaceTasks = new Map<string, Task[]>()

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

export async function readTasksForContext(
  ctx: { workspaceId: string; isOwner?: boolean } | null,
): Promise<Task[]> {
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
    return nonOwnerWorkspaceTasks.get(ctx.workspaceId) ?? []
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

export async function writeTasksForContext(
  ctx: { workspaceId: string; isOwner?: boolean } | null,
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
    nonOwnerWorkspaceTasks.set(ctx.workspaceId, tasks)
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
