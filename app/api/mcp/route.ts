import { createHash } from "crypto"
import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient } from "@/lib/tenancy"
import { enqueueRun } from "@/lib/queue"
import { hasScope, isAgentTokenFormat, normalizeScopes } from "@/lib/agent-token-rules"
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
 * token minted in Dock Settings. Every call is reads the workspace it was minted for;
 * nothing here accepts a workspace id from the client.
 */

interface TokenRow {
  id: string
  workspace_id: string
  label: string | null
  scopes: string[] | null
  created_by: string | null
}

function json(body: string, status = 200) {
  return new NextResponse(body, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })
}

function readToken(request: Request): string {
  const authorization = request.headers.get("authorization") ?? ""
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : ""
  return bearer || (request.headers.get("x-dock-agent-token") ?? "").trim()
}

async function authenticate(request: Request): Promise<TokenRow | null> {
  const token = readToken(request)
  if (!isAgentTokenFormat(token)) return null
  const digest = createHash("sha256").update(token, "utf8").digest("hex")
  const admin = adminClient()
  const { data } = await admin
    .from("workspace_agent_tokens")
    .select("id, workspace_id, label, scopes, created_by")
    .eq("token_hash", digest)
    .is("revoked_at", null)
    .maybeSingle()
  if (!data) return null
  const row = data as TokenRow
  const tokenId = row.id
  void admin
    .from("workspace_agent_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", tokenId)
    .then(() => undefined)
  return { ...row, scopes: normalizeScopes(row.scopes) }
}

async function workspaceOwner(admin: SupabaseClient, workspaceId: string): Promise<string | null> {
  const { data } = await admin.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle()
  return (data?.owner_id as string | undefined) ?? null
}

async function callTool(
  toolName: string,
  args: Record<string, unknown>,
  token: TokenRow,
): Promise<unknown> {
  const admin = adminClient()
  const workspaceId = token.workspace_id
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
        .select("id, kind, display_name, role, runtime_agent")
        .eq("workspace_id", workspaceId)
        .order("kind", { ascending: true })
      if (error) throw new Error(error.message)
      return { agents: data ?? [] }
    }

    case "dock_file_run": {
      const agentKey = readString(args, "agentKey").slice(0, 64)
      const prompt = readString(args, "prompt")
      if (!agentKey) throw new Error("agentKey is required")
      if (prompt.length < 5) throw new Error("prompt must be at least 5 characters")
      if (prompt.length > 2000) throw new Error("prompt must be at most 2000 characters")
      const modeInput = readString(args, "mode") || "plan"
      const mode = modeInput === "build" || modeInput === "explore" ? modeInput : "plan"
      const budgetCents = clampLimit(args.budgetCents, 100, 5000)
      const briefId = readString(args, "briefId") || null
      if (briefId && !isUuid(briefId)) throw new Error("briefId must be a uuid")

      const { data: agent } = await admin
        .from("agents")
        .select("id, agent_key, runtime_agent")
        .eq("workspace_id", workspaceId)
        .eq("runtime_agent", agentKey)
        .maybeSingle()
      if (!agent) throw new Error(`No agent with runtime key "${agentKey}" in this workspace`)

      const ownerId = token.created_by ?? (await workspaceOwner(admin, workspaceId))
      if (!ownerId) throw new Error("Workspace has no owner to attribute the run to")

      const run = await enqueueRun(admin, {
        workspaceId,
        ownerId,
        projectId: null,
        agentId: (agent.id as string | null) ?? null,
        agentKey: (agent.agent_key as string | null) ?? agentKey,
        target: "cloud",
        prompt,
        model: null,
        budgetCents,
        briefId,
        mode,
        actorKind: "agent_token",
        actorRef: token.id,
      })
      return { runId: run.id, status: run.status, agentKey, mode, budgetCents }
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`)
  }
}

export async function POST(request: Request) {
  const token = await authenticate(request)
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
