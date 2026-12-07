import { createHash } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient } from "@/lib/tenancy"
import { isAgentTokenFormat, normalizeScopes, type AgentScope } from "@/lib/agent-token-rules"

export interface AuthenticatedAgentIdentity {
  id: string
  displayName: string
  runtimeKey: string
  role: string
  createdBy: string | null
  signupMode: string | null
  client: string | null
}

export interface AuthenticatedAgentToken {
  id: string
  workspaceId: string
  label: string
  scopes: AgentScope[]
  createdBy: string | null
  createdAt: string | null
  agent: AuthenticatedAgentIdentity | null
}

export function extractBearerOrHeaderAgentToken(request: Request): string {
  const authorization = request.headers.get("authorization") ?? ""
  const bearer = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : ""
  return bearer || (request.headers.get("x-dock-agent-token") ?? "").trim()
}

/**
 * Authenticates a workspace-scoped `dock_…` SDK/MCP token and resolves its linked
 * first-class `public.agents` identity row (`config.tokenId === tokenRow.id`) when one exists.
 */
export async function authenticateWorkspaceAgentToken(
  request: Request,
  adminOverride?: SupabaseClient,
): Promise<AuthenticatedAgentToken | null> {
  const rawToken = extractBearerOrHeaderAgentToken(request)
  if (!isAgentTokenFormat(rawToken)) return null

  const digest = createHash("sha256").update(rawToken, "utf8").digest("hex")
  const admin = adminOverride ?? adminClient()

  const { data: tokenData } = await admin
    .from("workspace_agent_tokens")
    .select("id, workspace_id, label, scopes, created_by, created_at")
    .eq("token_hash", digest)
    .is("revoked_at", null)
    .maybeSingle()

  if (!tokenData) return null

  const row = tokenData as unknown as {
    id: string
    workspace_id: string
    label: string | null
    scopes: string[] | null
    created_by: string | null
    created_at?: string | null
  }

  void admin
    .from("workspace_agent_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", row.id)
    .then(() => undefined)

  // Resolve linked first-class agent identity in this workspace (if minted via /api/agents/signup)
  let agent: AuthenticatedAgentIdentity | null = null
  const { data: agentRows } = await admin
    .from("agents")
    .select("id, display_name, runtime_agent, role, config")
    .eq("workspace_id", row.workspace_id)
    .order("created_at", { ascending: false })
    .limit(50)

  if (Array.isArray(agentRows)) {
    const matched = (
      agentRows as unknown as Array<{
        id: string
        display_name: string
        runtime_agent: string
        role: string
        config: Record<string, unknown> | null
      }>
    ).find((a) => {
      const cfg = a.config && typeof a.config === "object" ? a.config : null
      return cfg?.tokenId === row.id
    })

    if (matched) {
      const cfg = matched.config && typeof matched.config === "object" ? matched.config : {}
      agent = {
        id: matched.id,
        displayName: matched.display_name,
        runtimeKey: matched.runtime_agent,
        role: matched.role,
        createdBy: typeof cfg.createdBy === "string" ? cfg.createdBy : row.created_by,
        signupMode: typeof cfg.signupMode === "string" ? cfg.signupMode : null,
        client: typeof cfg.client === "string" ? cfg.client : null,
      }
    }
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    label: row.label ?? "agent",
    scopes: normalizeScopes(row.scopes),
    createdBy: row.created_by,
    createdAt: row.created_at ?? null,
    agent,
  }
}
