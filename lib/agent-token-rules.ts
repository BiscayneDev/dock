/**
 * Agent token rules.
 *
 * Pure module: no runtime imports, no I/O, so `node --test` loads it directly.
 * Token shape: `dock_` + 43 base64url chars (32 random bytes). Only the sha256
 * digest is stored server-side; see db/migrations/0020_workspace_agent_tokens.sql.
 */

export const AGENT_TOKEN_PREFIX = "dock_"
// Older readers default unknown scopes to read. They must reject report
// credentials by format before they look up a workspace token.
export const REPORT_TOKEN_PREFIX = "dock-report-v2_"
const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/

export const AGENT_SCOPES = ["read", "file_run", "approve", "report"] as const
export type AgentScope = (typeof AGENT_SCOPES)[number]

const SCOPE_SET = new Set<string>(AGENT_SCOPES)

/** Shape check only; never a substitute for the digest comparison. */
export function isAgentTokenFormat(token: string): boolean {
  if (token.startsWith(REPORT_TOKEN_PREFIX)) return TOKEN_BODY.test(token.slice(REPORT_TOKEN_PREFIX.length))
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) return false
  return TOKEN_BODY.test(token.slice(AGENT_TOKEN_PREFIX.length))
}

/** Unknown or malformed scopes are dropped, never widened. Empty means "read". */
export function normalizeScopes(input: unknown): AgentScope[] {
  const values = Array.isArray(input) ? input : typeof input === "string" ? [input] : []
  const out: AgentScope[] = []
  for (const value of values) {
    if (typeof value !== "string") continue
    const scope = value.trim().toLowerCase()
    if (SCOPE_SET.has(scope) && !out.includes(scope as AgentScope)) out.push(scope as AgentScope)
  }
  return out.length > 0 ? out : ["read"]
}

export function hasScope(scopes: readonly string[], needed: AgentScope): boolean {
  return scopes.includes(needed)
}

/** Tools a token may call, derived from its scopes. Keeps the MCP list and the gate in sync. */
export function allowedToolNames(scopes: readonly string[]): string[] {
  const names = hasScope(scopes, "read") ? [
    "dock_today",
    "dock_list_decisions",
    "dock_get_brief",
    "dock_get_run",
    "dock_search_knowledge",
    "dock_list_agents",
    "dock_export_workspace",
  ] : []
  if (hasScope(scopes, "report")) names.push("dock_report_pr")
  if (hasScope(scopes, "file_run")) {
    names.push("dock_tinker_build", "dock_file_run", "dock_stage_brief", "dock_ingest_email", "dock_sync_knowledge")
  }
  if (hasScope(scopes, "approve")) names.push("dock_submit_verification")
  return names
}
