import { NextResponse } from "next/server"
import { readFile } from "fs/promises"
import path from "path"
import { randomUUID } from "crypto"
import type { Task } from "@/lib/tasks"
import { assistantContext } from "@/lib/assistant-store"
import { listGoalsForContext, upsertGoalForContext, type Goal } from "@/lib/goals-store"

export type { Goal } from "@/lib/goals-store"

export interface GoalWithProgress extends Goal {
  progress: {
    total: number
    done: number
    percent: number
  }
}

const TASKS_PATH = path.join(process.cwd(), "data", "tasks.json")

async function readTasks(): Promise<Task[]> {
  // Try KV first
  if (process.env.KV_REST_API_URL) {
    try {
      const { kv } = await import("@vercel/kv")
      const tasks = await kv.get<Task[]>("tasks")
      return tasks ?? []
    } catch {
      // Fall through to file
    }
  }
  try {
    const raw = await readFile(TASKS_PATH, "utf-8")
    return JSON.parse(raw) as Task[]
  } catch {
    return []
  }
}

function computeProgress(goal: Goal, tasks: Task[]): GoalWithProgress["progress"] {
  const linkedTasks = tasks.filter((t) => goal.taskIds.includes(t.id))
  const total = linkedTasks.length
  const done = linkedTasks.filter((t) => t.column === "done").length
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
  return { total, done, percent }
}

export async function GET() {
  const ctx = await assistantContext()
  const [goals, tasks] = await Promise.all([listGoalsForContext(ctx), readTasks()])

  const goalsWithProgress: GoalWithProgress[] = goals.map((goal) => ({
    ...goal,
    progress: computeProgress(goal, tasks),
  }))

  return NextResponse.json(goalsWithProgress)
}

export async function POST(request: Request) {
  const body = await request.json() as {
    title: string
    description?: string
    status?: "active" | "completed" | "paused"
    priority?: "high" | "medium" | "low"
    assignedTo?: string
  }

  if (!body.title || typeof body.title !== "string") {
    return NextResponse.json({ error: "title is required" }, { status: 400 })
  }

  const goal: Goal = {
    id: `goal-${randomUUID().slice(0, 8)}`,
    title: body.title,
    description: body.description,
    status: body.status ?? "active",
    priority: body.priority ?? "medium",
    assignedTo: body.assignedTo,
    createdAt: new Date().toISOString(),
    taskIds: [],
  }

  const ctx = await assistantContext()
  const saved = await upsertGoalForContext(ctx, goal)

  const tasks = await readTasks()
  const goalWithProgress: GoalWithProgress = {
    ...saved,
    progress: computeProgress(saved, tasks),
  }

  return NextResponse.json(goalWithProgress, { status: 201 })
}
