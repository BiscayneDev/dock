import { NextResponse } from "next/server"
import type { Task } from "@/lib/tasks"
import { requireAgentToken } from "@/lib/agent-auth"
import { assistantContext } from "@/lib/assistant-store"
import { agentTokenWorkspace } from "@/lib/tenancy"
import { getTaskForContext, updateTaskForContext, type TasksContext } from "@/lib/tasks-store"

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

// ── POST /api/tasks/agent-done ───────────────────────────────────────────────
// Body: { id, summary? }
// Moves task to "in-review", optionally appends summary to description.

export async function POST(request: Request) {
  const denied = requireAgentToken(request)
  if (denied) return denied

  try {
    const body = await request.json() as { id: string; summary?: string }

    if (!body.id || typeof body.id !== "string") {
      return NextResponse.json({ error: "id is required" }, { status: 400 })
    }

    const ctx = await tasksContext()
    const existing = await getTaskForContext(ctx, body.id)
    if (!existing) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 })
    }

    const updatedDescription = body.summary
      ? [existing.description, body.summary].filter(Boolean).join("\n\n---\n\n")
      : existing.description

    const updatedTask: Task = {
      ...existing,
      column: "in-review",
      description: updatedDescription,
      updatedAt: new Date().toISOString(),
    }

    const saved = await updateTaskForContext(ctx, existing.id, updatedTask)
    if (!saved) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 })
    }

    return NextResponse.json({ id: saved.id, column: saved.column })
  } catch {
    return NextResponse.json({ error: "Failed to mark task done" }, { status: 400 })
  }
}
