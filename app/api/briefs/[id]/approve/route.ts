import { after, NextResponse } from "next/server"
import { assistantContext, isUuid } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { executeApprovedBrief } from "@/lib/brief-runner"
import { syncWorkspaceKnowledge } from "@/lib/knowledge-sync-server"
import { approveBrief, BriefConflictError, CapExceededError, maxBriefBudgetCents } from "@/lib/briefs-store"

export const dynamic = "force-dynamic"
export const maxDuration = 300

/** The owner's approval is the only thing that turns a brief into a run. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })
  if (ctx.role !== "owner") return NextResponse.json({ error: "Owner required" }, { status: 403 })
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 })
  try {
    const { brief, runs, replayed } = await approveBrief(ctx.supabase, { workspaceId: ctx.workspaceId, ownerId: ctx.userId }, id, maxBriefBudgetCents(), adminClient())
    const runIds = runs.map((r) => r.id)
    if (replayed) return NextResponse.json({ brief, runIds })
    // Approval must kick execution server-side: the browser stream or the 3-runs/min cron is not
    // guaranteed. after() runs the durable brief runner post-response; a scheduling failure falls
    // back to a detached call so the approval itself never fails because of the kick.
    try {
      after(() =>
        executeApprovedBrief(adminClient(), {
          briefId: brief.id,
          workspaceId: ctx.workspaceId,
          ownerId: ctx.userId,
        }),
      )
    } catch {
      void executeApprovedBrief(adminClient(), {
        briefId: brief.id,
        workspaceId: ctx.workspaceId,
        ownerId: ctx.userId,
      }).catch(() => null)
    }
    // A decision is strategy: reconcile the living strategy doc with this brief now, not on a timer.
    try {
      after(() =>
        syncWorkspaceKnowledge({
          admin: adminClient(),
          workspaceId: ctx.workspaceId,
          ownerId: ctx.userId,
          target: "strategy",
        }),
      )
    } catch {
      void syncWorkspaceKnowledge({
        admin: adminClient(),
        workspaceId: ctx.workspaceId,
        ownerId: ctx.userId,
        target: "strategy",
      }).catch(() => null)
    }
    return NextResponse.json({ brief, runIds }, { status: 201 })
  } catch (error) {
    if (error instanceof BriefConflictError || error instanceof CapExceededError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    if (error instanceof Error && error.message === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 })
    return NextResponse.json({ error: error instanceof Error ? error.message : "Approval failed" }, { status: 500 })
  }
}
