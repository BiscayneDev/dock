import { listExternalReports } from "@/lib/external-report-store"
import { NextResponse } from "next/server"
import type { Task } from "@/lib/tasks"
import { enrichTaskBrief } from "@/lib/task-enrichment"
import { quoteBriefTools } from "@/lib/brief-quote"
import { appendEvent, ensureTaskConversation } from "@/lib/conversations"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import { assistantContext } from "@/lib/assistant-store"
import { createTaskForContext, listTasksForContext } from "@/lib/tasks-store"

export async function GET(request: Request) {
  const ctx = await assistantContext()
  if (new URL(request.url).searchParams.get("view") === "reports") {
    const headers = { "Cache-Control": "private, no-store" }
    const scope = ctx && ctx.userId + ":" + ctx.workspaceId
    if (!ctx || !scope || request.headers.get("X-Dock-Board-Scope") !== scope) {
      return NextResponse.json({ error: "Workspace unavailable" }, { status: 403, headers })
    }
    try {
      const reports = await listExternalReports(ctx.supabase, ctx.workspaceId)
      return NextResponse.json({ scope, reports }, { headers })
    } catch {
      return NextResponse.json({ error: "Reports unavailable" }, { status: 503, headers })
    }
  }
  const tasks = await listTasksForContext(ctx)
  return NextResponse.json(tasks)
}

export async function POST(request: Request) {
  try {
    const ctx = await assistantContext()
    const body = await request.json()

    const newTask: Task = {
      id: `task-${Date.now()}`,
      title: body.title,
      description: body.description || "",
      column: body.column || "backlog",
      priority: body.priority || "medium",
      assignee: body.assignee || "unassigned",
      tags: body.tags || [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    if (newTask.column === "backlog" || newTask.column === "planning") {
      const enrichment = await enrichTaskBrief(newTask)
      newTask.enrichedTitle = enrichment.enrichedTitle
      newTask.enrichedDescription = enrichment.enrichedDescription
      newTask.acceptanceCriteria = enrichment.acceptanceCriteria
      newTask.implementationPlan = enrichment.implementationPlan
      newTask.risks = enrichment.risks
      newTask.toolNeeds = enrichment.toolNeeds
      if (enrichment.toolNeeds.length > 0) {
        const tq = await quoteBriefTools(enrichment.toolNeeds)
        if (tq) {
          newTask.quote = {
            quoteId: tq.quote.quoteId,
            totalUsd: tq.quote.totalUsd,
            steps: tq.detail,
            expiresAt: tq.quote.expiresAt,
          }
        }
      }
    }

    await createTaskForContext(ctx, newTask)

    if ((!ctx || ctx.isOwner) && newTask.column === "planning") {
      const conversation = await ensureTaskConversation({
        taskId: newTask.id,
        title: newTask.enrichedTitle ?? newTask.title,
        agent: newTask.assignee === "unassigned" ? CHIEF_RUNTIME_KEY : newTask.assignee,
      })
      await appendEvent(conversation.id, {
        type: "task.linked",
        agent: newTask.assignee === "unassigned" ? CHIEF_RUNTIME_KEY : newTask.assignee,
        summary: `Linked task ${newTask.title} to planning conversation`,
        data: {
          taskId: newTask.id,
          taskTitle: newTask.title,
          column: newTask.column,
        },
      })
    }

    return NextResponse.json(newTask, { status: 201 })
  } catch {
    return NextResponse.json({ error: "Failed to create task" }, { status: 400 })
  }
}
