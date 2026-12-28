import { NextResponse } from "next/server"
import { assistantContext, getAssistantConversation, isUuid } from "@/lib/assistant-store"
import { workRunScope } from "@/lib/work-run-scope"
import { pendingDecisionId, runReason } from "@/lib/work-run-receipt"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import type { AssistantContext } from "@/lib/assistant-store"
import type { TaskRun } from "@/lib/queue"
import { getRun, listEvents } from "@/lib/queue"
import { agentTokenAuthorized } from "@/lib/agent-auth"
import { adminClient, agentTokenWorkspace } from "@/lib/tenancy"

export const dynamic = "force-dynamic"

interface Context {
  params: Promise<{ id: string }>
}

// IDs only from this run's existing owner-bound rows. Link resolution failure
// suppresses the link; it cannot turn an exact run into a different one.
async function workLinks(session: AssistantContext, run: TaskRun) {
  const raw = run.payload.conversationId
  const conversation = typeof raw === "string" && isUuid(raw)
    ? getAssistantConversation(session, raw).catch(() => null) : Promise.resolve(null)
  const decisions = async () => {
    try {
      const { data, error } = await session.supabase.from("decisions")
        .select("id,workspace_id,owner_id,requested_by_run,status,expires_at")
        .eq("workspace_id", session.workspaceId).eq("owner_id", session.userId)
        .eq("requested_by_run", run.id).eq("status", "pending").limit(2)
      return error ? null : pendingDecisionId(data, {
        runId:run.id, workspaceId:session.workspaceId, ownerId:session.userId,
      }, Date.now())
    } catch { return null }
  }
  const [chat, decisionId] = await Promise.all([conversation, decisions()])
  return {
    conversationId: chat && chat.id === raw && chat.owned === true && chat.agent === CHIEF_RUNTIME_KEY &&
      chat.projectId === run.projectId ? chat.id : null,
    decisionId,
  }
}

/**
 * GET /api/runs/:id — one run with its events. Accepts a browser session
 * (existing owner behavior, RLS-scoped) or a machine client via the
 * DOCK_AGENT_TOKEN bearer header (service-role read, single-workspace
 * deployments only; multi-workspace deployments reject token auth).
 */
export async function GET(request: Request, context: Context) {
  const { id } = await context.params
  if (!isUuid(id)) return NextResponse.json({ error: "Run not found" }, { status: 404 })

  const session = await assistantContext()
  // Work is an owner-only, session-bound view. No bearer fallback, events or raw payload.
  const work = new URL(request.url).searchParams.get("view") === "work"
  const scope = work ? await workRunScope(session, id) : null
  if (work && (!scope || request.headers.get("X-Dock-Run-Scope") !== scope)) return NextResponse.json({ error: "Run not found" }, { status: 404 })
  let client
  let tokenWorkspaceId: string | null = null
  if (session) {
    client = session.supabase
  } else if (agentTokenAuthorized(request)) {
    const tokenWs = await agentTokenWorkspace()
    if (tokenWs === "forbidden") {
      return NextResponse.json(
        { error: "agent token auth requires a single-workspace deployment" },
        { status: 403 },
      )
    }
    tokenWorkspaceId = tokenWs.workspaceId
    client = adminClient()
  } else {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 })
  }

  try {
    const run = await getRun(client, id)
    if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 })
    if (work) {
      if (!session || run.id !== id || run.workspaceId !== session.workspaceId || run.ownerId !== session.userId) {
        return NextResponse.json({ error: "Run not found" }, { status: 404 })
      }
      const links = await workLinks(session, run)
      if (await workRunScope(session, id) !== scope) {
        return NextResponse.json({ error: "Run not found" }, { status: 404 })
      }
      return NextResponse.json({ scope, run: {
        id: run.id, agentKey: run.agentKey, status: run.status, output: run.output,
        budgetCents: run.budgetCents, spentCents: run.spentCents,
        prompt: typeof run.payload.prompt === "string" ? run.payload.prompt : "",
        reason: runReason(run), ...links,
      } }, { headers: { "Cache-Control": "private, no-store" } })
    }
    if (tokenWorkspaceId && run.workspaceId !== tokenWorkspaceId) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 })
    }
    return NextResponse.json({ run, events: await listEvents(client, id) })
  } catch {
    return NextResponse.json({ error: "Run lookup failed" }, { status: 500 })
  }
}
