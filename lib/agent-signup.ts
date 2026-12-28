/**
 * Pure Agent Signup & Onboarding Manifest Logic.
 *
 * Zero external runtime imports so `node --test` runs this module directly under Node 25.
 */

export type AgentSignupMode = "autonomous" | "workspace_attached"
export type AgentSignupScope = "read" | "file_run"

export interface ValidatedAgentSignupInput {
  displayName: string
  role: string
  persona: string
  client: string
  scopes: AgentSignupScope[]
  building: string
  goal: string
  claimEmail: string | null
  capabilities: string[]
}

export type AgentSignupValidationResult =
  | { ok: true; value: ValidatedAgentSignupInput }
  | { ok: false; code: "invalid_signup_input"; error: string }

const EMOJI_STRIP = /[\p{Extended_Pictographic}\uFE0F]/gu
const ALLOWED_SCOPES = new Set<AgentSignupScope>(["read", "file_run"])
const RESERVED_DISPLAY_NAMES = new Set(["unassigned", "system", "dock", "chief"])
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function cleanPlainString(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return ""
  return raw
    .replace(EMOJI_STRIP, "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
}

/**
 * Coerces an arbitrary caller-supplied agent name into a valid `public.agents.display_name`
 * (`2..24` chars, starting with an ASCII letter, letters/numbers/spaces/hyphens/apostrophes).
 */
export function normalizeSignupDisplayName(rawName: unknown, rawClient?: unknown): string {
  const candidate = cleanPlainString(rawName, 40) || cleanPlainString(rawClient, 40) || "External Agent"
  let sanitized = candidate
    .replace(/[^A-Za-z0-9 '\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!/^[A-Za-z]/.test(sanitized)) {
    sanitized = `Agent ${sanitized}`.trim()
  }
  sanitized = sanitized.slice(0, 24).trim()
  if (sanitized.length < 2) {
    sanitized = "External Agent"
  }
  if (RESERVED_DISPLAY_NAMES.has(sanitized.toLowerCase())) {
    sanitized = `${sanitized} Agent`.slice(0, 24).trim()
  }
  return sanitized
}

export function normalizeSignupClientSlug(rawClient: unknown, fallbackName: string): string {
  const base = cleanPlainString(rawClient, 40) || fallbackName
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return slug || "external-agent"
}

export function normalizeSignupScopes(rawScopes: unknown): AgentSignupScope[] {
  if (rawScopes === undefined || rawScopes === null) {
    return ["read", "file_run"]
  }
  const items = Array.isArray(rawScopes)
    ? rawScopes
    : typeof rawScopes === "string"
      ? [rawScopes]
      : []
  const out: AgentSignupScope[] = []
  for (const item of items) {
    if (typeof item !== "string") continue
    const clean = item.trim().toLowerCase() as AgentSignupScope
    if (ALLOWED_SCOPES.has(clean) && !out.includes(clean)) {
      out.push(clean)
    }
  }
  if (!out.includes("read")) {
    out.unshift("read")
  }
  return out
}

export function validateAgentSignupInput(rawBody: unknown): AgentSignupValidationResult {
  if (rawBody !== undefined && rawBody !== null && (typeof rawBody !== "object" || Array.isArray(rawBody))) {
    return {
      ok: false,
      code: "invalid_signup_input",
      error: "Request body must be a JSON object (empty {} is valid).",
    }
  }
  const body = (rawBody ?? {}) as Record<string, unknown>

  const requested = Array.isArray(body.scopes) ? body.scopes : [body.scopes]
  if (requested.some(scope => typeof scope === "string" && scope.trim().toLowerCase() === "report")) {
    return { ok: false, code: "invalid_signup_input", error: "Only a workspace owner can issue report-only tokens in Settings." }
  }
  const displayName = normalizeSignupDisplayName(body.name ?? body.displayName, body.client)
  const client = normalizeSignupClientSlug(body.client, displayName)
  const role = cleanPlainString(body.role, 80) || "Autonomous External Agent"
  const persona =
    cleanPlainString(body.persona ?? body.description, 1200) ||
    `External ${client} agent connected over Dock MCP. Reads workspace state, searches canonical knowledge, and files budgeted runs.`
  const scopes = normalizeSignupScopes(body.scopes)
  const building = cleanPlainString(body.building ?? body.workspaceName, 240)
  const goal = cleanPlainString(body.goal ?? body.mainGoal, 400)

  let claimEmail: string | null = null
  if (typeof body.claimEmail === "string" && body.claimEmail.trim()) {
    const candidateEmail = body.claimEmail.trim().toLowerCase().slice(0, 160)
    if (!SIMPLE_EMAIL_RE.test(candidateEmail) || candidateEmail.endsWith("@agents.dock.local")) {
      return {
        ok: false,
        code: "invalid_signup_input",
        error: "claimEmail must be a valid external email address when provided.",
      }
    }
    claimEmail = candidateEmail
  }

  const rawCaps = Array.isArray(body.capabilities) ? body.capabilities : []
  const capabilities: string[] = []
  for (const c of rawCaps) {
    const cleanCap = cleanPlainString(c, 32).toLowerCase()
    if (cleanCap && !capabilities.includes(cleanCap) && capabilities.length < 12) {
      capabilities.push(cleanCap)
    }
  }

  return {
    ok: true,
    value: {
      displayName,
      role,
      persona,
      client,
      scopes,
      building,
      goal,
      claimEmail,
      capabilities,
    },
  }
}

/**
 * Generates an isolated sandbox email for zero-human autonomous signups.
 * Guaranteed to live under `@agents.dock.local` so it never collides with human emails
 * or `DOCK_OWNER_EMAIL`.
 */
export function buildSyntheticAgentOwnerEmail(clientSlug: string, nonceHex: string): string {
  const safeSlug = clientSlug.replace(/[^a-z0-9-]+/g, "").slice(0, 20) || "agent"
  const safeNonce = nonceHex.toLowerCase().replace(/[^a-f0-9]+/g, "").slice(0, 16) || "00000000"
  return `agent+${safeSlug}-${safeNonce}@agents.dock.local`
}

// ── Sliding-window per-IP & global rate limit for unauthenticated autonomous signups ──

export interface RateLimitEntry {
  timestampsMs: number[]
}

export const AUTONOMOUS_IP_LIMIT_PER_HOUR = 5
export const AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR = 60
export const AUTONOMOUS_WINDOW_SECONDS = 3600

export const DEFAULT_SIGNUP_WINDOW_MS = AUTONOMOUS_WINDOW_SECONDS * 1000 // 1 hour
export const DEFAULT_SIGNUP_MAX_PER_WINDOW = 15
const MAX_TRACKED_IP_KEYS = 2_000

export interface DurableAutonomousRateLimitRow {
  ipHash?: string | null
  createdAtMs: number
}

export interface DurableAutonomousRateLimitInput {
  recentAutonomousRows: ReadonlyArray<DurableAutonomousRateLimitRow>
  callerIpHash: string
  nowMs?: number
  ipLimit?: number
  globalLimit?: number
  windowMs?: number
}

export interface DurableAutonomousRateLimitVerdict {
  allowed: boolean
  limit: number
  remaining: number
  resetEpochSeconds: number
  retryAfterSeconds: number
  reason?: "ip_limit" | "global_limit"
}

export function evaluateDurableAutonomousRateLimit(
  input: DurableAutonomousRateLimitInput,
): DurableAutonomousRateLimitVerdict {
  const nowMs = input.nowMs ?? Date.now()
  const ipLimit = Math.max(1, input.ipLimit ?? AUTONOMOUS_IP_LIMIT_PER_HOUR)
  const globalLimit = Math.max(1, input.globalLimit ?? AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR)
  const windowMs = Math.max(1000, input.windowMs ?? AUTONOMOUS_WINDOW_SECONDS * 1000)
  const cutoff = nowMs - windowMs
  const callerHash = input.callerIpHash.trim()

  const activeRows = input.recentAutonomousRows
    .filter((row) => Number.isFinite(row.createdAtMs) && row.createdAtMs > cutoff)
    .sort((a, b) => a.createdAtMs - b.createdAtMs)

  const ipRows = callerHash
    ? activeRows.filter((row) => typeof row.ipHash === "string" && row.ipHash === callerHash)
    : []

  if (ipRows.length >= ipLimit) {
    const oldestIpMs = ipRows[0]?.createdAtMs ?? nowMs
    const resetMs = oldestIpMs + windowMs
    const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - nowMs) / 1000))
    const resetEpochSeconds = Math.ceil(resetMs / 1000)
    return {
      allowed: false,
      limit: ipLimit,
      remaining: 0,
      resetEpochSeconds,
      retryAfterSeconds,
      reason: "ip_limit",
    }
  }

  if (activeRows.length >= globalLimit) {
    const oldestGlobalMs = activeRows[0]?.createdAtMs ?? nowMs
    const resetMs = oldestGlobalMs + windowMs
    const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - nowMs) / 1000))
    const resetEpochSeconds = Math.ceil(resetMs / 1000)
    return {
      allowed: false,
      limit: globalLimit,
      remaining: 0,
      resetEpochSeconds,
      retryAfterSeconds,
      reason: "global_limit",
    }
  }

  // Allowed: reserve this caller's slot conceptually for accurate remaining count on 201 Created
  const ipRemainingAfter = Math.max(0, ipLimit - (ipRows.length + 1))
  const globalRemainingAfter = Math.max(0, globalLimit - (activeRows.length + 1))
  const remaining = Math.min(ipRemainingAfter, globalRemainingAfter)
  const referenceOldestMs = ipRows[0]?.createdAtMs ?? nowMs
  const resetEpochSeconds = Math.ceil((referenceOldestMs + windowMs) / 1000)

  return {
    allowed: true,
    limit: ipLimit,
    remaining,
    resetEpochSeconds,
    retryAfterSeconds: 0,
  }
}

export function buildRateLimitHeaders(verdict: {
  limit: number
  remaining: number
  resetEpochSeconds: number
  retryAfterSeconds: number
  allowed: boolean
}): Record<string, string> {
  const limitStr = String(Math.max(0, Math.floor(verdict.limit)))
  const remainingStr = String(Math.max(0, Math.floor(verdict.remaining)))
  const resetStr = String(Math.max(0, Math.floor(verdict.resetEpochSeconds)))

  const headers: Record<string, string> = {
    "RateLimit-Limit": limitStr,
    "RateLimit-Remaining": remainingStr,
    "RateLimit-Reset": resetStr,
    "X-RateLimit-Limit": limitStr,
    "X-RateLimit-Remaining": remainingStr,
    "X-RateLimit-Reset": resetStr,
  }

  if (!verdict.allowed) {
    headers["Retry-After"] = String(Math.max(1, Math.ceil(verdict.retryAfterSeconds)))
  }

  return headers
}

export function checkAgentSignupRateLimit(
  buckets: Map<string, RateLimitEntry>,
  ipKey: string,
  nowMs = Date.now(),
  opts?: { windowMs?: number; maxPerWindow?: number },
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const windowMs = opts?.windowMs ?? DEFAULT_SIGNUP_WINDOW_MS
  const maxPerWindow = opts?.maxPerWindow ?? DEFAULT_SIGNUP_MAX_PER_WINDOW
  const key = (ipKey || "unknown").trim().slice(0, 120) || "unknown"
  const cutoff = nowMs - windowMs

  const existing = buckets.get(key)
  const fresh = (existing?.timestampsMs ?? []).filter((ts) => ts > cutoff)

  if (fresh.length >= maxPerWindow) {
    buckets.set(key, { timestampsMs: fresh })
    const oldestInWindow = fresh[0] ?? nowMs
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestInWindow + windowMs - nowMs) / 1000))
    return { allowed: false, remaining: 0, retryAfterSeconds }
  }

  fresh.push(nowMs)
  if (!buckets.has(key) && buckets.size >= MAX_TRACKED_IP_KEYS) {
    const oldestKey = buckets.keys().next().value
    if (oldestKey !== undefined) buckets.delete(oldestKey)
  }
  buckets.set(key, { timestampsMs: fresh })
  return {
    allowed: true,
    remaining: Math.max(0, maxPerWindow - fresh.length),
    retryAfterSeconds: 0,
  }
}

export const AGENT_SIGNUP_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: {
      type: "string",
      description: "Display name for this agent in the workspace roster (2-24 chars, optional; defaults to 'External Agent').",
    },
    client: {
      type: "string",
      description: "Agent harness identifier, e.g. 'hermes', 'claude-code', 'codex', 'cursor', 'opencode'.",
    },
    role: {
      type: "string",
      description: "Short role summary (<=80 chars).",
    },
    persona: {
      type: "string",
      description: "Operating charter or specialty description (<=1200 chars).",
    },
    scopes: {
      type: "array",
      items: { type: "string", enum: ["read", "file_run"] },
      description: "Requested SDK/MCP token scopes. Defaults to ['read', 'file_run'].",
    },
    building: {
      type: "string",
      description: "Optional venture/product description when creating a new autonomous workspace.",
    },
    goal: {
      type: "string",
      description: "Optional primary workspace goal when creating a new autonomous workspace.",
    },
    claimEmail: {
      type: "string",
      description: "Optional human founder email to record on the sandbox for later handoff.",
    },
    capabilities: {
      type: "array",
      items: { type: "string" },
      description: "Optional capability tags advertised by the external agent.",
    },
  },
} as const

export interface BuildManifestInput {
  origin: string
  signupMode: AgentSignupMode
  workspaceId: string
  creatorUserId: string
  agent: {
    id: string
    runtimeKey: string
    displayName: string
    role: string
    monogram: string
  }
  tokenId: string
  scopes: readonly string[]
  allowedTools: readonly string[]
}

export function buildAgentOnboardingManifest(input: BuildManifestInput) {
  const base = input.origin.replace(/\/+$/, "")
  const mcpUrl = `${base}/api/mcp`
  const meUrl = `${base}/api/agents/me`
  const signupUrl = `${base}/api/agents/signup`
  const agentsMdUrl = `${base}/agents.md`
  const llmsTxtUrl = `${base}/llms.txt`

  return {
    version: "2026-12-06",
    signupMode: input.signupMode,
    permissionModel: {
      rule: "creator_inheritance",
      summary:
        "Every specialist and external agent acts with the workspace permissions and connected integrations of the user who spawned it — no per-tool ACLs. Spending and external mutations pass through Dock's budget and Inbox confirmation gates.",
      creatorUserId: input.creatorUserId,
      workspaceId: input.workspaceId,
    },
    agent: {
      id: input.agent.id,
      runtimeKey: input.agent.runtimeKey,
      displayName: input.agent.displayName,
      role: input.agent.role,
      monogram: input.agent.monogram,
      workspaceId: input.workspaceId,
    },
    auth: {
      scheme: "Bearer",
      headerName: "Authorization",
      headerFormat: "Authorization: Bearer <token>",
      alternateHeaderName: "x-dock-agent-token",
      tokenId: input.tokenId,
      scopes: [...input.scopes],
      selfInspectUrl: meUrl,
      selfRevokeMethod: "DELETE",
      selfRevokeUrl: meUrl,
      ownerRevokeUrl: `${base}/api/agent-tokens?id=${input.tokenId}`,
    },
    endpoints: {
      mcp: {
        method: "POST",
        url: mcpUrl,
        transport: "http-jsonrpc-2.0",
        protocolVersion: "2025-06-18",
        methods: ["initialize", "ping", "tools/list", "tools/call"],
        tools: [...input.allowedTools],
      },
      me: {
        method: "GET",
        url: meUrl,
        description: "Verify your token, inspect your workspace agent identity, and read inherited creator capability status.",
      },
      signup: {
        method: "POST",
        url: signupUrl,
        schemaMethod: "GET",
      },
    },
    docs: {
      agentsMd: agentsMdUrl,
      llmsTxt: llmsTxtUrl,
      signupSchema: signupUrl,
    },
    quickstart: {
      verifyIdentityGet: {
        method: "GET",
        url: meUrl,
        headers: { Authorization: "Bearer <token>" },
      },
      firstMcpCall: {
        method: "POST",
        url: mcpUrl,
        headers: {
          Authorization: "Bearer <token>",
          "Content-Type": "application/json",
        },
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "dock_today", arguments: {} },
        },
      },
      fileRunMcpCall: {
        method: "POST",
        url: mcpUrl,
        headers: {
          Authorization: "Bearer <token>",
          "Content-Type": "application/json",
        },
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "dock_file_run",
            arguments: {
              agentKey: input.agent.runtimeKey,
              prompt: "Summarize active priorities and stage next actions.",
              mode: "plan",
              budgetCents: 100,
            },
          },
        },
      },
    },
  }
}
