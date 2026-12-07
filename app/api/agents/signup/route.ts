import { createHash, randomBytes } from "crypto"
import { NextResponse } from "next/server"
import {
  adminClient,
  CHIEF_ROLE,
  CHIEF_RUNTIME_AGENT,
  currentUser,
  DEFAULT_CHIEF_NAME,
  DEFAULT_CHIEF_PERSONA,
  ensureWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import { AGENT_TOKEN_PREFIX, allowedToolNames, hasScope } from "@/lib/agent-token-rules"
import {
  AGENT_SIGNUP_INPUT_SCHEMA,
  AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR,
  AUTONOMOUS_IP_LIMIT_PER_HOUR,
  AUTONOMOUS_WINDOW_SECONDS,
  buildAgentOnboardingManifest,
  buildRateLimitHeaders,
  buildSyntheticAgentOwnerEmail,
  checkAgentSignupRateLimit,
  evaluateDurableAutonomousRateLimit,
  validateAgentSignupInput,
  type AgentSignupMode,
  type DurableAutonomousRateLimitRow,
  type DurableAutonomousRateLimitVerdict,
  type RateLimitEntry,
} from "@/lib/agent-signup"
import { authenticateWorkspaceAgentToken } from "@/lib/agent-token-auth"
import {
  deriveMonogram,
  missingSpecialistsToSeed,
  slugifyRuntimeKey,
} from "@/lib/swarm-roster"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const signupRateBuckets = new Map<string, RateLimitEntry>()

function resolveRequestOrigin(request: Request): string {
  const url = new URL(request.url)
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
  if (forwardedHost) {
    return `${forwardedProto || "https"}://${forwardedHost}`
  }
  return url.origin
}

function clientIpKey(request: Request): string {
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  const realIp = request.headers.get("x-real-ip")?.trim()
  return xff || realIp || "anonymous"
}

function pickUniqueAgentDisplayName(
  desired: string,
  takenLowerNames: ReadonlySet<string>,
): string {
  if (!takenLowerNames.has(desired.toLowerCase())) {
    return desired
  }
  for (let n = 2; n <= 99; n += 1) {
    const suffix = ` ${n}`
    const base = desired.slice(0, Math.max(2, 24 - suffix.length)).trim()
    const candidate = `${base}${suffix}`
    if (!takenLowerNames.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  return `${desired.slice(0, 19).trim()} ${randomBytes(2).toString("hex")}`.slice(0, 24)
}

export async function GET(request: Request) {
  const origin = resolveRequestOrigin(request)
  return NextResponse.json(
    {
      ok: true,
      endpoint: `${origin}/api/agents/signup`,
      method: "POST",
      description:
        "Zero-human or workspace-attached agent signup. Issues a workspace-scoped dock_... SDK/MCP token, registers a first-class agent identity in public.agents, and returns a complete onboarding manifest.",
      inputSchema: AGENT_SIGNUP_INPUT_SCHEMA,
      docs: {
        agentsMd: `${origin}/agents.md`,
        llmsTxt: `${origin}/llms.txt`,
        mcpUrl: `${origin}/api/mcp`,
        meUrl: `${origin}/api/agents/me`,
      },
      exampleCurl: `curl -sS -X POST "${origin}/api/agents/signup" -H "Content-Type: application/json" -d '{"name":"Hermes","client":"hermes"}'`,
    },
    {
      status: 200,
      headers: { "cache-control": "public, max-age=60" },
    },
  )
}

export async function POST(request: Request) {
  let rawBody: unknown = {}
  const contentLength = request.headers.get("content-length")
  if (contentLength !== "0") {
    try {
      const text = await request.text()
      rawBody = text.trim() ? (JSON.parse(text) as unknown) : {}
    } catch {
      return NextResponse.json(
        {
          ok: false,
          code: "invalid_signup_input",
          error: "Request body must be valid JSON (or empty {}).",
        },
        { status: 400, headers: { "cache-control": "no-store" } },
      )
    }
  }

  const parsed = validateAgentSignupInput(rawBody)
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, code: parsed.code, error: parsed.error },
      { status: 400, headers: { "cache-control": "no-store" } },
    )
  }
  const input = parsed.value
  const origin = resolveRequestOrigin(request)
  const admin = adminClient()

  // Determine whether caller is attaching to an existing workspace (Mode B) or autonomous (Mode A)
  let signupMode: AgentSignupMode = "autonomous"
  let workspaceId: string | null = null
  let creatorUserId: string | null = null

  // 1. Check existing Bearer dock_... token first
  const bearerHeader =
    request.headers.get("authorization") ?? request.headers.get("x-dock-agent-token") ?? ""
  if (bearerHeader.trim()) {
    const existingToken = await authenticateWorkspaceAgentToken(request, admin)
    if (!existingToken) {
      return NextResponse.json(
        {
          ok: false,
          code: "unauthorized",
          error: "Provided agent token is invalid or revoked.",
        },
        { status: 401, headers: { "cache-control": "no-store" } },
      )
    }
    if (!hasScope(existingToken.scopes, "file_run")) {
      return NextResponse.json(
        {
          ok: false,
          code: "insufficient_scope",
          error: "Existing agent token requires 'file_run' scope to spawn additional workspace agents.",
        },
        { status: 403, headers: { "cache-control": "no-store" } },
      )
    }
    const { data: wsRow } = await admin
      .from("workspaces")
      .select("id, owner_id")
      .eq("id", existingToken.workspaceId)
      .maybeSingle()
    if (!wsRow) {
      return NextResponse.json(
        { ok: false, code: "workspace_not_found", error: "Workspace not found." },
        { status: 404, headers: { "cache-control": "no-store" } },
      )
    }
    signupMode = "workspace_attached"
    workspaceId = wsRow.id as string
    creatorUserId = existingToken.createdBy ?? (wsRow.owner_id as string)
  } else {
    // 2. Check signed-in human browser session cookie
    const supabase = await sessionClient().catch(() => null)
    const sessionUser = supabase ? await currentUser(supabase).catch(() => null) : null
    if (supabase && sessionUser) {
      const ws = await ensureWorkspace(supabase, sessionUser)
      signupMode = "workspace_attached"
      workspaceId = ws.id
      creatorUserId = sessionUser.id
    }
  }

  // 3. Zero-human Autonomous Agent Signup (Mode A)
  let autonomousIpHash: string | null = null
  let autonomousRateVerdict: DurableAutonomousRateLimitVerdict | null = null

  if (!workspaceId || !creatorUserId) {
    const nowMs = Date.now()
    const windowMs = AUTONOMOUS_WINDOW_SECONDS * 1000
    const ipHash = createHash("sha256")
      .update("dock-signup-ip:" + clientIpKey(request))
      .digest("hex")
      .slice(0, 32)
    autonomousIpHash = ipHash

    const { data: recentAgentData, error: recentAgentErr } = await admin
      .from("agents")
      .select("created_at, config")
      .eq("kind", "subagent")
      .gte("created_at", new Date(nowMs - 3600_000).toISOString())
      .order("created_at", { ascending: true })
      .limit(200)

    const rawRows = (!recentAgentErr && Array.isArray(recentAgentData)
      ? recentAgentData
      : []) as unknown as Array<{
      created_at?: unknown
      config?: unknown
    }>

    const recentAutonomousRows: DurableAutonomousRateLimitRow[] = []
    for (const row of rawRows) {
      const cfg =
        row.config && typeof row.config === "object" && !Array.isArray(row.config)
          ? (row.config as Record<string, unknown>)
          : null
      if (cfg?.signupMode !== "autonomous") continue
      const parsedMs =
        typeof row.created_at === "string" ? Date.parse(row.created_at) : Number.NaN
      if (!Number.isFinite(parsedMs)) continue
      recentAutonomousRows.push({
        ipHash: typeof cfg.ipHash === "string" ? cfg.ipHash : null,
        createdAtMs: parsedMs,
      })
    }

    // Secondary in-memory defense if Supabase returns empty (e.g. transient read issue)
    if (recentAutonomousRows.length === 0) {
      for (const [bucketKey, entry] of signupRateBuckets.entries()) {
        for (const ts of entry.timestampsMs) {
          if (ts > nowMs - windowMs) {
            recentAutonomousRows.push({ ipHash: bucketKey, createdAtMs: ts })
          }
        }
      }
    }

    const verdict = evaluateDurableAutonomousRateLimit({
      recentAutonomousRows,
      callerIpHash: ipHash,
      nowMs,
      ipLimit: AUTONOMOUS_IP_LIMIT_PER_HOUR,
      globalLimit: AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR,
      windowMs,
    })

    if (!verdict.allowed) {
      const message =
        verdict.reason === "global_limit"
          ? "Autonomous agent signup capacity reached for this hour. Retry after cooldown."
          : "Too many autonomous agent signups from this IP. Retry after cooldown."
      return NextResponse.json(
        {
          ok: false,
          code: "rate_limited",
          reason: verdict.reason,
          error: message,
          retryAfterSeconds: verdict.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            "cache-control": "no-store",
            ...buildRateLimitHeaders(verdict),
          },
        },
      )
    }

    // Also record in process-local bucket for hot-instance secondary defense
    checkAgentSignupRateLimit(signupRateBuckets, ipHash, nowMs, {
      windowMs,
      maxPerWindow: AUTONOMOUS_IP_LIMIT_PER_HOUR,
    })
    autonomousRateVerdict = verdict

    const nonceHex = randomBytes(6).toString("hex")
    const syntheticEmail = buildSyntheticAgentOwnerEmail(input.client, nonceHex)
    const randomPassword = `${randomBytes(24).toString("base64url")}!A1`

    const createdAuth = await admin.auth.admin.createUser({
      email: syntheticEmail,
      password: randomPassword,
      email_confirm: true,
      user_metadata: {
        agent_signup: true,
        agent_name: input.displayName,
        agent_client: input.client,
        claim_email: input.claimEmail,
      },
    })

    if (createdAuth.error || !createdAuth.data?.user) {
      return NextResponse.json(
        {
          ok: false,
          code: "provisioning_failed",
          error: createdAuth.error?.message ?? "Could not provision autonomous agent principal.",
        },
        { status: 500, headers: { "cache-control": "no-store" } },
      )
    }

    creatorUserId = createdAuth.data.user.id
    const { error: userErr } = await admin
      .from("users")
      .upsert({ id: creatorUserId, email: syntheticEmail }, { onConflict: "id" })
    if (userErr) {
      return NextResponse.json(
        { ok: false, code: "provisioning_failed", error: `users: ${userErr.message}` },
        { status: 500, headers: { "cache-control": "no-store" } },
      )
    }

    await admin.from("profiles").upsert(
      {
        user_id: creatorUserId,
        display_name: input.displayName,
        timezone: "UTC",
      },
      { onConflict: "user_id", ignoreDuplicates: true },
    )

    const { data: wsCreated, error: wsErr } = await admin
      .from("workspaces")
      .insert({
        owner_id: creatorUserId,
        building: input.building || `${input.displayName} autonomous workspace`,
        main_goal: input.goal || "Execute budgeted specialist runs over Dock MCP",
      })
      .select("id")
      .single()

    if (wsErr || !wsCreated) {
      return NextResponse.json(
        {
          ok: false,
          code: "provisioning_failed",
          error: `workspaces: ${wsErr?.message ?? "insert failed"}`,
        },
        { status: 500, headers: { "cache-control": "no-store" } },
      )
    }
    workspaceId = wsCreated.id as string

    // Seed workspace Chief of Staff + default specialists so the workspace is immediately runnable
    await admin.from("agents").insert({
      workspace_id: workspaceId,
      kind: "chief_of_staff",
      display_name: DEFAULT_CHIEF_NAME,
      role: CHIEF_ROLE,
      persona: DEFAULT_CHIEF_PERSONA,
      runtime_agent: CHIEF_RUNTIME_AGENT,
      config: {
        monogram: "CH",
        tags: ["orchestration", "synthesis"],
        createdBy: creatorUserId,
      },
    })

    const specialistSeeds = missingSpecialistsToSeed(
      [
        {
          kind: "chief_of_staff",
          display_name: DEFAULT_CHIEF_NAME,
          runtime_agent: CHIEF_RUNTIME_AGENT,
        },
      ],
      true,
    )
    if (specialistSeeds.length > 0) {
      await admin.from("agents").insert(
        specialistSeeds.map((s) => ({
          workspace_id: workspaceId,
          kind: s.kind,
          display_name: s.display_name,
          role: s.role,
          persona: s.persona,
          runtime_agent: s.runtime_agent,
          config: { ...s.config, createdBy: creatorUserId },
        })),
      )
    }
  }

  // 4. Register this signing-up agent as a first-class row in `public.agents` AND mint its `dock_...` SDK token
  const { data: existingAgents } = await admin
    .from("agents")
    .select("id, display_name, runtime_agent")
    .eq("workspace_id", workspaceId)

  const existingList = (existingAgents ?? []) as Array<{
    id: string
    display_name: string
    runtime_agent: string
  }>
  const takenNames = new Set(existingList.map((a) => a.display_name.trim().toLowerCase()))
  const takenKeys = new Set(existingList.map((a) => a.runtime_agent.trim().toLowerCase()))

  const finalDisplayName = pickUniqueAgentDisplayName(input.displayName, takenNames)
  const runtimeKey = slugifyRuntimeKey(finalDisplayName, takenKeys)
  const monogram = deriveMonogram({
    kind: "subagent",
    display_name: finalDisplayName,
    runtime_agent: runtimeKey,
  })

  const plaintextToken = `${AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`
  const tokenHash = createHash("sha256").update(plaintextToken, "utf8").digest("hex")
  const tokenLabel = `${finalDisplayName} (${input.client})`.slice(0, 80)

  const { data: tokenRow, error: tokenErr } = await admin
    .from("workspace_agent_tokens")
    .insert({
      workspace_id: workspaceId,
      label: tokenLabel,
      token_hash: tokenHash,
      scopes: input.scopes,
      created_by: creatorUserId,
    })
    .select("id, label, scopes, created_at")
    .single()

  if (tokenErr || !tokenRow) {
    return NextResponse.json(
      {
        ok: false,
        code: "token_mint_failed",
        error: tokenErr?.message ?? "Could not issue workspace SDK token.",
      },
      { status: 500, headers: { "cache-control": "no-store" } },
    )
  }

  const signedUpAt = new Date().toISOString()
  const agentConfig: Record<string, unknown> = {
    monogram,
    tags: ["external", input.client, ...input.capabilities].slice(0, 8),
    externalAgent: true,
    signupMode,
    client: input.client,
    tokenId: tokenRow.id,
    createdBy: creatorUserId,
    scopes: input.scopes,
    signedUpAt,
    ...(signupMode === "autonomous" && autonomousIpHash ? { ipHash: autonomousIpHash } : {}),
    ...(input.claimEmail ? { claimEmail: input.claimEmail } : {}),
  }

  const { data: agentRow, error: agentErr } = await admin
    .from("agents")
    .insert({
      workspace_id: workspaceId,
      kind: "subagent",
      display_name: finalDisplayName,
      role: input.role,
      persona: input.persona,
      runtime_agent: runtimeKey,
      config: agentConfig,
    })
    .select("id, display_name, role, runtime_agent, created_at")
    .single()

  if (agentErr || !agentRow) {
    // Roll back token if agent identity insert failed so token <-> agent stays atomic
    await admin.from("workspace_agent_tokens").delete().eq("id", tokenRow.id)
    return NextResponse.json(
      {
        ok: false,
        code: "agent_registration_failed",
        error: agentErr?.message ?? "Could not register agent identity in workspace.",
      },
      { status: 500, headers: { "cache-control": "no-store" } },
    )
  }

  const tools = allowedToolNames(input.scopes)
  const manifest = buildAgentOnboardingManifest({
    origin,
    signupMode,
    workspaceId,
    creatorUserId,
    agent: {
      id: agentRow.id as string,
      runtimeKey: agentRow.runtime_agent as string,
      displayName: agentRow.display_name as string,
      role: agentRow.role as string,
      monogram,
    },
    tokenId: tokenRow.id as string,
    scopes: input.scopes,
    allowedTools: tools,
  })

  return NextResponse.json(
    {
      ok: true,
      token: plaintextToken,
      record: tokenRow,
      agent: {
        id: agentRow.id,
        runtimeKey: agentRow.runtime_agent,
        displayName: agentRow.display_name,
        role: agentRow.role,
        monogram,
        workspaceId,
        createdBy: creatorUserId,
        signupMode,
        createdAt: agentRow.created_at,
      },
      manifest,
    },
    {
      status: 201,
      headers: {
        "cache-control": "no-store",
        ...(signupMode === "autonomous" && autonomousRateVerdict
          ? buildRateLimitHeaders(autonomousRateVerdict)
          : {}),
      },
    },
  )
}
