import { NextResponse } from "next/server"
import { quoteBriefTools } from "@/lib/brief-quote"
import { createJob, getJob } from "@/lib/buoy"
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

/**
 * POST /api/tasks/:id/quote
 *   { action: "refresh" }                      — re-derive the quoted plan from toolNeeds
 *   { action: "approve", rail: "shipusd"|"usdc" } — create the Buoy job from the quote
 *
 * The quote IS the approval UX: approving this card approves the whole plan once.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = (await request.json()) as {
      action?: "refresh" | "approve"
      rail?: "shipusd" | "usdc"
    }
    const ctx = await tasksContext()
    const task = await getTaskForContext(ctx, id)
    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 })
    }
    const toolNeeds = task.toolNeeds ?? []

    if (body.action === "approve") {
      if (!task.quote) {
        return NextResponse.json({ error: "Task has no quote to approve" }, { status: 400 })
      }
      if (task.jobId && task.jobStatus === "pending") {
        const existing = await getJob(task.jobId)
        if (existing && existing.status === "pending") {
          return NextResponse.json({ task, job: existing }) // idempotent re-approve
        }
      }
      const rail = body.rail ?? "shipusd"
      let quote = task.quote
      // Quotes are immutable with a 5-min TTL — if expired, re-derive the
      // plan from toolNeeds (same needs, fresh quote) before job creation.
      if (Date.now() > Date.parse(quote.expiresAt)) {
        const refreshed = toolNeeds.length > 0 ? await quoteBriefTools(toolNeeds) : null
        if (refreshed) {
          quote = {
            quoteId: refreshed.quote.quoteId,
            totalUsd: refreshed.quote.totalUsd,
            steps: refreshed.detail,
            expiresAt: refreshed.quote.expiresAt,
          }
        }
      }
      const job = await createJob(
        {
          quoteId: quote.quoteId,
          totalUsd: quote.totalUsd,
          steps: quote.steps,
          createdAt: task.updatedAt,
          expiresAt: quote.expiresAt,
        },
        rail,
        task.id
      )
      if (!job) {
        return NextResponse.json({ error: "Buoy unavailable — job not created" }, { status: 502 })
      }
      const next = {
        ...task,
        quote,
        jobId: job.jobId,
        jobStatus: job.status,
        updatedAt: new Date().toISOString(),
      }
      const saved = await updateTaskForContext(ctx, id, next)
      if (!saved) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 })
      }
      return NextResponse.json({ task: saved, job }, { status: 201 })
    }

    // action: "refresh" (default)
    if (toolNeeds.length === 0) {
      return NextResponse.json({ task, quote: null })
    }
    const tq = await quoteBriefTools(toolNeeds)
    const next = {
      ...task,
      quote: tq
        ? {
            quoteId: tq.quote.quoteId,
            totalUsd: tq.quote.totalUsd,
            steps: tq.detail,
            expiresAt: tq.quote.expiresAt,
          }
        : undefined,
      updatedAt: new Date().toISOString(),
    }
    const saved = await updateTaskForContext(ctx, id, next)
    if (!saved) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 })
    }
    return NextResponse.json({ task: saved, quote: tq?.quote ?? null })
  } catch {
    return NextResponse.json({ error: "Failed to process quote" }, { status: 500 })
  }
}
