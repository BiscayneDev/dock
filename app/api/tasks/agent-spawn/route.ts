import { NextResponse } from "next/server"
import type { Task, Agent, Priority } from "@/lib/tasks"
import { requireAgentToken } from "@/lib/agent-auth"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import { assistantContext } from "@/lib/assistant-store"
import { agentTokenWorkspace } from "@/lib/tenancy"
import { createTaskForContext, type TasksContext } from "@/lib/tasks-store"

// Tasks live in Supabase (migration 0023) through lib/tasks-store; data/tasks.json is only the
// local-dev fallback inside that store, never read directly here.

/** Session first, then the single-workspace agent-token binding; null means no workspace. */
async function tasksContext(): Promise<TasksContext | null> {
  const ctx = await assistantContext()
  if (ctx) return { workspaceId: ctx.workspaceId, isOwner: ctx.isOwner }
  try {
    const tokenWs = await agentTokenWorkspace()
    if (tokenWs !== "forbidden") {
      return { workspaceId: tokenWs.workspaceId, isOwner: true }
    }
  } catch {
    // no Supabase env -> tasks-store file fallback
  }
  return null
}

// ── Valid agent types ────────────────────────────────────────────────────────

const VALID_AGENTS: Agent[] = [CHIEF_RUNTIME_KEY, "scout", "deal-flow", "builder", "baron", "unassigned"]

function normalizeAgent(input: string): Agent {
  if (VALID_AGENTS.includes(input as Agent)) return input as Agent
  return "unassigned"
}

// ── POST /api/tasks/agent-spawn ──────────────────────────────────────────────
// Body: { agent, title, description?, priority?, tags? }
// Creates a task in "in-progress" column and returns the task id.

export async function POST(request: Request) {
  const denied = requireAgentToken(request)
  if (denied) return denied

  try {
    const body = await request.json() as {
      agent: string
      title: string
      description?: string
      priority?: string
      tags?: string[]
    }

    if (!body.title || typeof body.title !== "string") {
      return NextResponse.json({ error: "title is required" }, { status: 400 })
    }

    const validPriorities: Priority[] = ["high", "medium", "low"]
    const priority: Priority =
      body.priority && validPriorities.includes(body.priority as Priority)
        ? (body.priority as Priority)
        : "medium"

    const ctx = await tasksContext()

    const newTask: Task = {
      id: `task-${Date.now()}`,
      title: body.title,
      description: body.description ?? "",
      column: "in-progress",
      priority,
      assignee: normalizeAgent(body.agent ?? ""),
      tags: body.tags ?? [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    await createTaskForContext(ctx, newTask)

    return NextResponse.json(
      { id: newTask.id, title: newTask.title, column: newTask.column },
      { status: 201 }
    )
  } catch {
    return NextResponse.json({ error: "Failed to spawn task" }, { status: 400 })
  }
}
