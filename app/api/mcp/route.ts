import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient } from "@/lib/tenancy"
import { enqueueRun } from "@/lib/queue"
import { resolveModelRef } from "@/lib/inference"
import { SHIPYARD_AUTO_MODEL } from "@/lib/route-preview"
import { hasScope } from "@/lib/agent-token-rules"
import {
  authenticateWorkspaceAgentToken,
  type AuthenticatedAgentToken,
} from "@/lib/agent-token-auth"
import { resolveCreatorUserId } from "@/lib/creator-permissions"
import {
  clampLimit,
  findTool,
  initializeResult,
  invalidParams,
  isUuid,
  likePattern,
  methodNotFound,
  parseRpcBody,
  readString,
  rpcError,
  rpcResult,
  toolError,
  toolsFor,
  toolText,
} from "@/lib/mcp-protocol"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * MCP endpoint. One POST per JSON-RPC message, no session, no SSE.
 * Auth: `Authorization: Bearer dock_…` (or `x-dock-agent-token`), a workspace-scoped
 * token minted via `/api/agents/signup` or Dock Settings (`/api/agent-tokens`).
 * Every call reads and writes strictly within the workspace the token was minted for.
 */

function json(body: string, status = 200) {
  return new NextResponse(body, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })
}

async function workspaceOwner(admin: SupabaseClient, workspaceId: string): Promise<string | null> {
  const { data } = await admin.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle()
  return (data?.owner_id as string | undefined) ?? null
}

async function callTool(
  toolName: string,
  args: Record<string, unknown>,
  token: AuthenticatedAgentToken,
): Promise<unknown> {
  const admin = adminClient()
  const workspaceId = token.workspaceId
  const scopes = token.scopes ?? ["read"]
  const definition = findTool(toolName)
  if (!definition) throw new Error(`Unknown tool: ${toolName}`)
  if (!hasScope(scopes, definition.scope)) {
    throw new Error(`Token is missing the "${definition.scope}" scope required by ${toolName}`)
  }

  switch (toolName) {
    case "dock_today": {
      const [decisions, briefs, liveRuns] = await Promise.all([
        admin
          .from("decisions")
          .select("id, kind, title, expires_at")
          .eq("workspace_id", workspaceId)
          .eq("status", "pending")
          .order("created_at", { ascending: false })
          .limit(10),
        admin
          .from("project_briefs")
          .select("id, goal, state, budget_cents, spent_cents")
          .eq("workspace_id", workspaceId)
          .in("state", ["proposed", "approved", "running"])
          .order("updated_at", { ascending: false })
          .limit(10),
        admin
          .from("task_runs")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId)
          .in("status", ["queued", "leased", "running"]),
      ])
      return {
        pendingDecisions: decisions.data ?? [],
        activeBriefs: briefs.data ?? [],
        liveRuns: liveRuns.count ?? 0,
      }
    }

    case "dock_list_decisions": {
      const status = readString(args, "status") || "pending"
      const limit = clampLimit(args.limit, 20, 50)
      let query = admin
        .from("decisions")
        .select("id, kind, title, summary, artifact_ref, status, expires_at, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(limit)
      if (status !== "any") query = query.eq("status", status)
      const { data, error } = await query
      if (error) throw new Error(error.message)
      return { decisions: data ?? [] }
    }

    case "dock_get_brief": {
      const briefId = readString(args, "briefId")
      if (!isUuid(briefId)) throw new Error("briefId must be a uuid")
      const { data: brief, error } = await admin
        .from("project_briefs")
        .select("id, goal, context, deliverables, budget_cents, spent_cents, state, output_summary, error, created_at, decided_at, finished_at")
        .eq("workspace_id", workspaceId)
        .eq("id", briefId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      if (!brief) throw new Error("Brief not found in this workspace")
      const { data: runs } = await admin
        .from("task_runs")
        .select("id, agent_key, status, output, error, budget_cents, spent_cents, created_at, finished_at")
        .eq("workspace_id", workspaceId)
        .contains("payload", { briefId })
        .order("created_at", { ascending: true })
        .limit(8)
      return { brief, runs: runs ?? [] }
    }

    case "dock_search_knowledge": {
      const queryText = readString(args, "query")
      if (!queryText) throw new Error("query is required")
      const pattern = likePattern(queryText)
      if (!pattern) throw new Error("query has no searchable characters")
      const limit = clampLimit(args.limit, 8, 25)
      const { data, error } = await admin
        .from("knowledge_documents")
        .select("doc_id, type, title, description, body, trust_tier")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .or(`title.ilike.${pattern},body.ilike.${pattern}`)
        .limit(limit)
      if (error) throw new Error(error.message)
      const documents = (data ?? []).map((doc) => ({
        ...doc,
        body: typeof doc.body === "string" ? doc.body.slice(0, 1200) : "",
      }))
      return { documents }
    }

    case "dock_list_agents": {
      const { data, error } = await admin
        .from("agents")
        .select("id, kind, display_name, role, runtime_agent, config")
        .eq("workspace_id", workspaceId)
        .order("kind", { ascending: true })
      if (error) throw new Error(error.message)
      const agents = (data ?? []).map((row) => {
        const cfg =
          row.config && typeof row.config === "object" && !Array.isArray(row.config)
            ? (row.config as Record<string, unknown>)
            : {}
        return {
          id: row.id,
          kind: row.kind,
          display_name: row.display_name,
          role: row.role,
          runtime_agent: row.runtime_agent,
          externalAgent: Boolean(cfg.externalAgent),
          client: typeof cfg.client === "string" ? cfg.client : null,
          isCaller: Boolean(token.agent && token.agent.id === row.id),
        }
      })
      return { agents }
    }

    case "dock_file_run": {
      const requestedKey = readString(args, "agentKey").slice(0, 64)
      const fallbackKey = token.agent?.runtimeKey ?? ""
      const prompt = readString(args, "prompt")
      if (prompt.length < 5) throw new Error("prompt must be at least 5 characters")
      if (prompt.length > 2000) throw new Error("prompt must be at most 2000 characters")
      const modeInput = readString(args, "mode") || "plan"
      const mode = modeInput === "build" || modeInput === "explore" ? modeInput : "plan"
      const budgetCents = clampLimit(args.budgetCents, 100, 5000)
      const briefId = readString(args, "briefId") || null
      if (briefId && !isUuid(briefId)) throw new Error("briefId must be a uuid")

      const targetKey = requestedKey || fallbackKey
      let agentQuery = admin
        .from("agents")
        .select("id, runtime_agent, config")
        .eq("workspace_id", workspaceId)

      if (targetKey) {
        agentQuery = agentQuery.eq("runtime_agent", targetKey)
      } else {
        agentQuery = agentQuery.eq("kind", "chief_of_staff")
      }

      const { data: agent } = await agentQuery.maybeSingle()
      if (!agent) {
        throw new Error(
          targetKey
            ? `No agent with runtime key "${targetKey}" in this workspace`
            : "No Chief of Staff configured in this workspace",
        )
      }

      const wsOwner = await workspaceOwner(admin, workspaceId)
      if (!wsOwner) throw new Error("Workspace has no owner to attribute the run to")
      const agentCfg =
        agent.config && typeof agent.config === "object" && !Array.isArray(agent.config)
          ? (agent.config as Record<string, unknown>)
          : null
      const creatorId = resolveCreatorUserId({
        agentCreatedBy: typeof agentCfg?.createdBy === "string" ? agentCfg.createdBy : null,
        tokenCreatedBy: token.createdBy,
        workspaceOwnerId: wsOwner,
      })
      const resolvedAgentKey = String(agent.runtime_agent)

      const shipyardReady = Boolean(
        process.env.SHIPYARD_INFERENCE_URL ||
          process.env.SHIPYARD_INFERENCE_API_KEY ||
          process.env.SHIPYARD_ROUTE_KEY ||
          process.env.SHIPYARD_CONNECT_ENC_KEY,
      )
      const resolvedModel =
        resolveModelRef(resolvedAgentKey) ?? (shipyardReady ? SHIPYARD_AUTO_MODEL : null)

      const run = await enqueueRun(admin, {
        workspaceId,
        ownerId: creatorId,
        projectId: null,
        agentId: (agent.id as string | null) ?? null,
        agentKey: resolvedAgentKey,
        target: "cloud",
        prompt,
        model: resolvedModel,
        budgetCents,
        briefId,
        mode,
        actorKind: "agent_token",
        actorRef: token.id,
      })
      return {
        runId: run.id,
        status: run.status,
        agentKey: resolvedAgentKey,
        mode,
        budgetCents,
      }
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`)
  }
}

export async function POST(request: Request) {
  const token = await authenticateWorkspaceAgentToken(request)
  if (!token) {
    return new NextResponse(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "www-authenticate": 'Bearer realm="dock"',
      },
    })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(rpcError(null, { code: -32700, message: "Parse error" }))
  }

  const parsed = parseRpcBody(body)
  if (!parsed.ok) return json(rpcError(parsed.id, parsed.error))

  const { id, method, params } = parsed
  const isNotification = id === null && method.startsWith("notifications/")

  if (isNotification) return new NextResponse(null, { status: 202 })
  if (id === null) {
    return json(rpcError(null, { code: -32600, message: "Invalid Request", data: "Missing id" }))
  }

  switch (method) {
    case "initialize":
      return json(rpcResult(id, initializeResult()))

    case "ping":
      return json(rpcResult(id, {}))

    case "tools/list":
      return json(rpcResult(id, { tools: toolsFor(token.scopes ?? ["read"]) }))

    case "tools/call": {
      const name = readString(params, "name")
      const args = params.arguments
      if (!name) return json(rpcError(id, invalidParams("name is required")))
      if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
        return json(rpcError(id, invalidParams("arguments must be an object")))
      }
      try {
        const result = await callTool(name, (args as Record<string, unknown>) ?? {}, token)
        return json(rpcResult(id, toolText(result)))
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tool failed"
        return json(rpcResult(id, toolError(message)))
      }
    }

    default:
      return json(rpcError(id, methodNotFound(method)))
  }
}

function methodNotAllowed() {
  return new NextResponse(JSON.stringify({ error: "method_not_allowed" }), {
    status: 405,
    headers: { "content-type": "application/json", allow: "POST" },
  })
}

export async function GET() {
  return methodNotAllowed()
}

export async function DELETE() {
  return methodNotAllowed()
}
