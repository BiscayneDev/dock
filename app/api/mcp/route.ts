import { createHash } from "node:crypto"
import { sanitizeVerification } from "@/lib/builder-verification"
import {fileExperiment} from "@/lib/tinker/runs"
import {readRef} from "@/lib/tinker/contract"
import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient } from "@/lib/tenancy"
import { reportExternalPr } from "@/lib/external-report-store"
import { enqueueRun } from "@/lib/queue"
import { ingestEmailToKnowledge } from "@/lib/email-ingest-server"
import { syncWorkspaceKnowledge, type SyncTarget } from "@/lib/knowledge-sync-server"
import { chiefKey, createBriefs, loadRoster } from "@/lib/briefs-store"
import { composeLaunchSwarmBrief } from "@/lib/launch-swarm"
import { readStoredCrossModelCritique } from "@/lib/critic-gate"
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
  runLink,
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

function outputDigest(output: unknown) {
  return typeof output === "string" && output.trim() ? createHash("sha256").update(output, "utf8").digest("hex") : null
}

async function readVerification(admin: SupabaseClient, runId: string, outputHash: string, actorRef: string | null) {
  const { data, error } = await admin.from("task_run_events").select("data, created_at")
    .eq("run_id", runId).eq("kind", "builder_verification")
    .order("created_at", { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error("Could not load verification")
  if (data?.data?.outputHash !== outputHash || !data.data.tokenId || data.data.tokenId === actorRef) return null
  const checks = sanitizeVerification(data.data.checks)
  return checks ? { checks, outputHash, createdAt: data.created_at } : null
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
    case "dock_report_pr":
      return reportExternalPr(admin, token, args)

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
          .select("id, goal, state, budget_cents")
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
      // Never report "nothing active" when a read failed: an external agent acts on this answer.
      for (const res of [decisions, briefs, liveRuns]) {
        if (res.error) throw new Error(res.error.message)
      }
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
        .select("id, goal, context, deliverables, assignments, budget_cents, state, output_summary, error, created_at, decided_at, finished_at")
        .eq("workspace_id", workspaceId)
        .eq("id", briefId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      if (!brief) throw new Error("Brief not found in this workspace")
      const { data: runs, error: runsError } = await admin
        .from("task_runs")
        .select("id, agent_key, status, output, error, budget_cents, spent_cents, created_at, finished_at")
        .eq("workspace_id", workspaceId)
        .contains("payload", { briefId })
        .order("created_at", { ascending: true })
        .limit(8)
      if (runsError) throw new Error(runsError.message)
      // Briefs do not store spend; it is the sum of their runs.
      const spentCents = (runs ?? []).reduce((t, r) => t + (Number(r.spent_cents) || 0), 0)
      return { brief: { ...brief, spent_cents: spentCents }, runs: runs ?? [] }
    }

    case "dock_submit_verification": {
      if (Object.keys(args).sort().join() !== "checks,outputHash,runId" ||
          typeof args.runId !== "string" || !isUuid(args.runId) ||
          typeof args.outputHash !== "string" || !/^[a-f0-9]{64}$/.test(args.outputHash)) {
        throw new Error("Expected runId, outputHash and checks only")
      }
      const { runId, outputHash } = args
      const checks = sanitizeVerification(args.checks)
      if (!checks) throw new Error("Invalid verification checks")
      if (!token.id || !token.createdBy || token.createdBy !== await workspaceOwner(admin, workspaceId)) {
        throw new Error("Verification requires a token minted by the workspace owner")
      }
      const { data: run, error } = await admin.from("task_runs").select("output, payload, actor_ref")
        .eq("workspace_id", workspaceId).eq("owner_id", token.createdBy).eq("id", runId)
        .eq("agent_key", "builder").eq("status", "succeeded").maybeSingle()
      if (error || !run || run.payload?.tinker !== undefined) throw new Error("Eligible Builder run not found")
      if (run.actor_ref === token.id) throw new Error("Use a different token from the one that filed the run")
      if (outputDigest(run.output) !== outputHash) throw new Error("Verification does not match the current output")
      const target = await admin.from("beacon_targets").select("repo_id")
        .eq("workspace_id", workspaceId).eq("owner_id", token.createdBy).eq("repo", checks.repo).maybeSingle()
      if (target.error || !target.data) throw new Error("Repository is not enrolled by this owner")
      const event = await admin.from("task_run_events").insert({
        run_id: runId, kind: "builder_verification", data: { checks, outputHash, tokenId: token.id },
      })
      if (event.error) throw new Error("Could not save verification")
      return { runId, outputHash, recorded: true }
    }

    case "dock_get_run": {
      const runId = readString(args, "runId")
      if (!isUuid(runId)) throw new Error("runId must be a uuid")
      const { data: run, error } = await admin
        .from("task_runs")
        .select(
          "id, agent_key, status, payload, model, budget_cents, spent_cents, output, error, actor_kind, actor_ref, created_at, started_at, finished_at",
        )
        .eq("workspace_id", workspaceId)
        .eq("id", runId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      if (!run) throw new Error("Run not found in this workspace")

      const { data: critiqueEvent, error: critiqueError } = await admin
        .from("task_run_events")
        .select("data, created_at")
        .eq("run_id", runId)
        .eq("kind", "cross_model_critique")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()

      const payloadObj =
        run.payload && typeof run.payload === "object" && !Array.isArray(run.payload)
          ? (run.payload as Record<string, unknown>)
          : {}
      const stored = readStoredCrossModelCritique(payloadObj.critique)
      const event = readStoredCrossModelCritique(critiqueEvent?.data)
      if (critiqueError && (!stored || stored.verdict === "unavailable")) throw new Error("Could not load critique")
      // Neither source may turn an outstanding blocker or outage into a pass.
      const critique = stored?.p0.length ? stored : event?.p0.length ? event :
        stored?.verdict === "unavailable" ? stored : event ?? stored

      const outputHash = outputDigest(run.output)
      const verification = outputHash && run.agent_key === "builder" && run.status === "succeeded" &&
        payloadObj.tinker === undefined ? await readVerification(admin, runId, outputHash, run.actor_ref) : null
      return {
        ...runLink(run.id, process.env.NEXT_PUBLIC_APP_URL),
        outputHash,
        verification,
        run: {
          id: run.id,
          agentKey: run.agent_key,
          status: run.status,
          tinker: readRef(payloadObj),
          mode: typeof payloadObj.mode === "string" ? payloadObj.mode : "plan",
          model: run.model,
          budgetCents: run.budget_cents,
          spentCents: run.spent_cents,
          output: run.output,
          error: run.error,
          actorKind: run.actor_kind,
          createdAt: run.created_at,
          startedAt: run.started_at,
          finishedAt: run.finished_at,
        },
        critique,
      }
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

    case "dock_export_workspace": {
      const [docsRes, briefsRes, ledgerRes] = await Promise.all([
        admin
          .from("knowledge_documents")
          .select("doc_id, type, status, title, description, body, trust_tier, updated_at")
          .eq("workspace_id", workspaceId)
          .eq("status", "active")
          .order("updated_at", { ascending: false })
          .limit(100),
        admin
          .from("project_briefs")
          .select("id, goal, state, budget_cents, output_summary, created_at, finished_at")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(50),
        admin
          .from("ledger_entries")
          .select("id, kind, agent_key, summary, cost_cents, created_at")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(100),
      ])
      return {
        exportedAt: new Date().toISOString(),
        workspaceId,
        knowledgeDocuments: docsRes.data ?? [],
        briefs: briefsRes.data ?? [],
        ledgerEntries: ledgerRes.data ?? [],
      }
    }

    case "dock_tinker_build": {
      if (args.parentRunId && !hasScope(scopes, "read")) throw Error("Revisions require read scope")
      const ownerId = token.createdBy || await workspaceOwner(admin, workspaceId)
      if (!ownerId) throw Error("Missing workspace owner")
      return fileExperiment(admin, { workspaceId, ownerId, tokenId:token.id }, args)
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
      const briefId = readString(args, "briefId").toLowerCase() || null
      if (args.briefId !== undefined && (!briefId || !isUuid(briefId))) throw new Error("briefId must be a uuid")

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
      if (creatorId !== wsOwner || token.createdBy !== wsOwner) throw new Error("Agent unavailable in this workspace")
      // Completion writes results back through the brief. Never accept a caller's
      // project or attach to a proposed, historical or foreign brief.
      let projectId: string | null = null
      if (briefId) {
        const unavailable = "Running brief not found in this workspace"
        const { data: brief, error } = await admin.from("project_briefs")
          .select("project_id, conversation_id")
          .eq("id", briefId).eq("workspace_id", workspaceId).eq("owner_id", creatorId)
          .eq("state", "running").maybeSingle()
        if (error || !brief) throw new Error(unavailable)
        projectId = brief.project_id
        if (projectId) {
          const project = await admin.from("projects").select("id")
            .eq("id", projectId).eq("workspace_id", workspaceId).maybeSingle()
          if (project.error || !project.data) throw new Error(unavailable)
        }
        if (brief.conversation_id) {
          const thread = await admin.from("conversations").select("project_id")
            .eq("id", brief.conversation_id).eq("workspace_id", workspaceId).eq("owner_id", creatorId).maybeSingle()
          if (thread.error || !thread.data || thread.data.project_id !== projectId) throw new Error(unavailable)
        }
      }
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
        projectId,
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
        ...runLink(run.id, process.env.NEXT_PUBLIC_APP_URL),
        status: run.status,
        agentKey: resolvedAgentKey,
        mode,
        budgetCents,
      }
    }

    case "dock_stage_brief": {
      const goal = readString(args, "goal").slice(0, 280)
      if (goal.length < 5) throw new Error("goal must be at least 5 characters")
      const context = readString(args, "context").slice(0, 1800) || null
      const budgetCents = clampLimit(args.budgetCents, 200, 5000)

      const wsOwner = await workspaceOwner(admin, workspaceId)
      if (!wsOwner) throw new Error("Workspace has no owner to attribute the brief to")
      const creatorId = resolveCreatorUserId({
        tokenCreatedBy: token.createdBy,
        workspaceOwnerId: wsOwner,
      })

      const [roster, resolvedChief] = await Promise.all([
        loadRoster(admin, workspaceId).catch(() => []),
        chiefKey(admin, workspaceId),
      ])
      const proposal = composeLaunchSwarmBrief({
        goal,
        story: context,
        budgetCents,
        roster: roster.map((r) => ({
          key: r.key,
          displayName: r.displayName,
          isChief: r.isChief,
        })),
      })
      if (!proposal) throw new Error("Could not compose swarm brief")

      const created = await createBriefs(
        admin,
        { workspaceId, ownerId: creatorId },
        {
          projectId: null,
          conversationId: null,
          proposals: [proposal],
          defaultAgentKey: resolvedChief ?? "chief",
        },
      )
      const brief = created[0]
      if (!brief) throw new Error("Could not persist swarm brief")
      return {
        briefId: brief.id,
        state: brief.state,
        goal: brief.goal,
        budgetCents: brief.budgetCents,
        spentCents: 0,
        specialists: proposal.assignments.map((a) => a.agentKey),
        note: "Staged in state 'proposed' ($0.00 spent). Runs start only after human approval in Dock /work or /inbox.",
      }
    }

    case "dock_ingest_email": {
      const query = readString(args, "query")
      const max = clampLimit(args.max, 10, 10)
      const ownerId = token.createdBy ?? (await workspaceOwner(admin, workspaceId))
      if (!ownerId) throw new Error("Workspace has no owner to attribute ingested knowledge to")
      const result = await ingestEmailToKnowledge({ admin, workspaceId, ownerId, query, max })
      if (!result.ok) throw new Error(result.error ?? "Email ingest failed")
      return { query: result.query, ingested: result.ingested, skipped: result.skipped }
    }

    case "dock_sync_knowledge": {
      const rawTarget = readString(args, "target")
      const target: SyncTarget = rawTarget === "strategy" || rawTarget === "code" ? rawTarget : "all"
      const sinceDays = clampLimit(args.sinceDays, 7, 30)
      const ownerId = token.createdBy ?? (await workspaceOwner(admin, workspaceId))
      if (!ownerId) throw new Error("Workspace has no owner to attribute synced knowledge to")
      const result = await syncWorkspaceKnowledge({ admin, workspaceId, ownerId, target, sinceDays })
      if (!result.ok && result.errors.length > 0) throw new Error(result.errors[0])
      return result
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`)
  }
}

export async function POST(request: Request) {
  const token = await authenticateWorkspaceAgentToken(request)
  // Owner-issued tokens and autonomous agents both have a canonical workspace
  // owner. A missing or former creator must not inherit a successor's access.
  if (!token?.createdBy || token.createdBy !== await workspaceOwner(adminClient(), token.workspaceId)) {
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
      return json(rpcResult(id, token.scopes.includes("report") ? {
        ...initializeResult(),
        instructions: "Report an existing GitHub PR with dock_report_pr. Ask the owner for the project ID. Reports are unverified and visible to workspace members. Never submit private details without permission.",
      } : initializeResult()))

    case "ping":
      return json(rpcResult(id, {}))

    case "tools/list":
      return json(rpcResult(id, { tools: toolsFor(token.scopes ?? ["read"]).filter(tool => tool.name !== "dock_tinker_build" || (process.env.DOCK_TINKER_QUEUE === "1" && (!process.env.DOCK_TINKER_WORKSPACE || token.workspaceId === process.env.DOCK_TINKER_WORKSPACE))) }))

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
