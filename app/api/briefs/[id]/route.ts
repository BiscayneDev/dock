import { NextResponse } from "next/server"
import { assistantContext, isUuid } from "@/lib/assistant-store"
import { getBrief } from "@/lib/briefs-store"

import { adminClient } from "@/lib/tenancy"
import { rollupRunEventsEconomics } from "@/lib/run-economics"
import { listEventsForRuns } from "@/lib/queue"

export const dynamic = "force-dynamic"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 })
  const brief = await getBrief(ctx.supabase, id)
  if (!brief || brief.workspaceId !== ctx.workspaceId) return NextResponse.json({ error: "Not found" }, { status: 404 })
  // Members retain the RLS-visible shared status. Run telemetry and decision links stay owner-scoped.
  if (brief.ownerId !== ctx.userId) return NextResponse.json(brief)
  if (new URL(_request.url).searchParams.get("progress") === "1" && brief.state !== "proposed") {
    const scope = { workspace_id: ctx.workspaceId, owner_id: ctx.userId }
    const { data, error } = await ctx.supabase.from("task_runs").select("id,status")
      .match(scope).eq("payload->>briefId", id).limit(21)
    if (error || !data || data.length > 20) {
      return NextResponse.json({...brief, progress:{steps:[],partial:true}})
    }
    const ids = data.map(row => row.id)
    if (ids.length) {
      const [events, pending] = await Promise.all([
        listEventsForRuns(adminClient(), ids).catch(() => null),
        ctx.supabase.from("decisions").select("id,expires_at").match(scope)
          .in("requested_by_run", ids).eq("status","pending").like("artifact_ref","github:pr:%").limit(1).maybeSingle()
      ])
      const steps = (events ?? []).flatMap(event => {
        if (event.kind !== "tool_call") return []
        const tool = (event.data.detail as Record<string, unknown> | undefined)?.tool ?? event.data.tool
        return typeof tool === "string" && /^[a-z0-9_]{1,60}$/.test(tool) ? [tool] : []
      })
      const d = pending.data
      const decision = d && (!d.expires_at || Date.parse(d.expires_at)>Date.now()) ? d.id : undefined
      const partial = !events || events.length >= 2000 || !!pending.error
      return NextResponse.json({...brief, progress:{
        steps, decision, partial,
        queued: data.every(row => row.status === "queued"),
        awaitingApproval: data.some(row => row.status === "awaiting_approval"),
        meteredCostUsd: partial || !events ? null : rollupRunEventsEconomics(events).meteredCostUsd,
      }})
    }
  }
  return NextResponse.json(brief)
}
