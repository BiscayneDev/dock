import { syncTracker } from "@/lib/tinker/automation"
import { updatePrompt } from "@/lib/tinker/flow"
import { key } from "@/lib/tinker/stable-id"
import { after } from "next/server"
import { canvasBinding, publisherContext } from "@/lib/tinker/access"
import { adminClient } from "@/lib/tenancy"
import { enqueueRun } from "@/lib/queue"
import { resolveModelRef } from "@/lib/inference"
import { SHIPYARD_AUTO_MODEL } from "@/lib/route-preview"
import { executeQueuedRunById } from "@/lib/worker"
import { readRecords, trackerBudget, trackerCheck } from "@/lib/tinker/records"
import { isUuid } from "@/lib/mcp-protocol"

export const maxDuration = 180
const json = (body: object, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  })
export async function POST(req: Request) {
  if (
    req.headers.get("x-tinker") !== "1" ||
    req.headers.get("origin") !== new URL(req.url).origin
  )
    return json({}, 403)
  const ctx = await publisherContext()
  if (!ctx) return json({}, 403)
  const body = await req.json().catch(() => null)
  if (!isUuid(body?.canvasId) || !isUuid(body?.toolId)) return json({}, 400)
  const { toolId, canvasId } = body
  const binding = await canvasBinding(ctx, canvasId)
  if (!binding || binding.scope !== body.scope) return json({}, 403)
  const admin = adminClient()
  const scope = { workspaceId: ctx.workspaceId, ownerId: ctx.userId }
  const result = await readRecords(admin, scope, { canvasId, toolId })
  if (result.error) return json({ error: result.error }, 503)
  const tool = result.tools?.[0]
  if (!tool) return json({ hidden: true })
  if (["enable", "pause", "refresh"].includes(body.action)) {
    if (!tool.weekly || body.revision !== tool.revision)
      return json({ error: "Reload the latest revision." }, 409)
    try {
      return json(
        await syncTracker(admin, { ...scope, canvasId, toolId }, body.action),
      )
    } catch (e) {
      return json(
        { error: e instanceof Error ? e.message : "Sync failed." },
        409,
      )
    }
  }
  const actorRef = "tracker:" + toolId
  const { data, error } = await ctx.supabase
    .from("task_runs")
    .select("id,status,output,error,spent_cents,created_at")
    .match({
      workspace_id: scope.workspaceId,
      owner_id: scope.ownerId,
      actor_ref: actorRef,
    })
    .eq("payload->>conversationId", canvasId)
    .order("created_at", { ascending: false })
    .limit(1)
  if (error) return json({ error: "Could not load crew checks." }, 503)
  const run = data?.[0]
  if (body.action === "read") return json({ tool, run })
  if (
    (body.action !== "check" && body.action !== "update") ||
    (body.action === "update" &&
      (!tool.sync ||
        !tool.records?.some(
          (r) => r.status === "Open" && r.verdict !== "pending",
        ))) ||
    body.budgetCents !== trackerBudget ||
    body.revision !== tool.revision ||
    body.previous !== (run?.id ?? null) ||
    tool.truncated ||
    !tool.count
  )
    return json({ error: "Refresh the saved tracker before checking." }, 409)
  if (run && ["queued", "leased", "running"].includes(run.status))
    return json({ tool, run })
  const queued = await enqueueRun(ctx.supabase, {
    ...scope,
    trackerRunId: key(
      [
        scope.workspaceId,
        scope.ownerId,
        canvasId,
        toolId,
        run?.id ?? "initial",
      ].join("/"),
    ),
    agentKey: "scout",
    agentId: null,
    projectId: null,
    target: "cloud",
    model: resolveModelRef("scout") ?? SHIPYARD_AUTO_MODEL,
    mode: "plan",
    prompt: body.action === "update" ? updatePrompt : trackerCheck,
    conversationId: canvasId,
    actorRef,
    budgetCents: trackerBudget,
  })
  after(async () => {
    await executeQueuedRunById(admin, queued.id)
  })
  return json({ tool, run: { id: queued.id, status: "queued" } }, 202)
}
