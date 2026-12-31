// Private, pre-registered public clients only. No DCR, CIMD fetches or token passthrough.
import { createHash, randomBytes } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { AuthenticatedAgentToken } from "./agent-token-auth"
import { adminClient, currentUser, resolveUserWorkspace, sessionClient } from "./tenancy"

export const REPORT_SCOPE = "report"
export const ACCESS_PREFIX = "dock-oauth-report-v1_"
const REFRESH_PREFIX = "dock-oauth-refresh-v1_"
const CODE_PREFIX = "dock-oauth-code-v1_"
const CLIENTS = {
  "dock-chatgpt-private": { label: "ChatGPT (MCP)", redirect: "https://chatgpt.com/connector_platform_oauth_redirect" },
  "dock-claude-private": { label: "Claude (MCP)", redirect: "https://claude.ai/api/mcp/auth_callback" },
} as const
type ClientId = keyof typeof CLIENTS
export type OAuthConfig = { origin: string; resource: string; issuer: string; metadata: string }
const FORM_LIMIT = 8192

export function oauthConfig(requestOrigin?: string): OAuthConfig | null {
  if (process.env.DOCK_REPORT_OAUTH_ENABLED !== "1") return null
  const origin = process.env.DOCK_REPORT_OAUTH_ORIGIN
  if (!origin || (requestOrigin && requestOrigin !== origin)) return null
  try {
    const parsed = new URL(origin)
    if (parsed.origin !== origin || parsed.username || parsed.password ||
      (parsed.protocol !== "https:" && !(process.env.NODE_ENV === "test" &&
       parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname)))) return null
  } catch { return null }
  return { origin, issuer: origin, resource: origin + "/api/mcp/reports",
    metadata: origin + "/.well-known/oauth-protected-resource/api/mcp/reports" }
}
export function clientFor(id: unknown) {
  return typeof id === "string" && Object.hasOwn(CLIENTS, id) ? CLIENTS[id as ClientId] : null
}
export function resourceMetadata(c: OAuthConfig) {
  return { resource: c.resource, authorization_servers: [c.issuer], scopes_supported: [REPORT_SCOPE], bearer_methods_supported: ["header"] }
}
export function issuerMetadata(c: OAuthConfig) {
  return { issuer: c.issuer, authorization_endpoint: c.origin + "/connect/mcp-report",
    token_endpoint: c.origin + "/api/mcp-oauth/token", revocation_endpoint: c.origin + "/api/mcp-oauth/revoke",
    response_types_supported: ["code"], response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"], scopes_supported: [REPORT_SCOPE, "offline_access"],
    authorization_response_iss_parameter_supported: true }
}
export const oauthJson = (body: unknown, status = 200, extra?: Record<string, string>) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...extra },
})
export function challenge(c: OAuthConfig) {
  return oauthJson({ error: "unauthorized" }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${c.metadata}", scope="${REPORT_SCOPE}"`,
  })
}
export const oauthUnavailable = () => oauthJson({ error: "not_found" }, 404)
export const oauthError = (error: string, status = 400) => oauthJson({ error }, status)
export const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex")
const issue = (prefix: string) => prefix + randomBytes(32).toString("base64url")
const validSecret = (raw: unknown, prefix: string): raw is string =>
  typeof raw === "string" && raw.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(raw.slice(prefix.length))
export const validVerifier = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(v)
export const pkce = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url")
export function reportScope(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return REPORT_SCOPE
  if (typeof value !== "string") return null
  const values = value.split(" ")
  return values.length === 1 && values[0] === REPORT_SCOPE ? REPORT_SCOPE :
    values.length === 2 && values.includes(REPORT_SCOPE) && values.includes("offline_access") ? "report offline_access" : null
}
type Query = Record<string, string | string[] | undefined>
export function authorizationRequest(query: Query, c: OAuthConfig) {
  const client = clientFor(query.client_id)
  if (!client || query.redirect_uri !== client.redirect) return { ok: false as const, redirect: null }
  const state = typeof query.state === "string" && query.state.length <= 512 ? query.state : null
  const scope = reportScope(query.scope)
  const error = query.resource !== c.resource || query.response_type !== "code" ||
    !state || query.code_challenge_method !== "S256" ||
    typeof query.code_challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge) ||
    Object.values(query).some(Array.isArray) || (query.response_mode !== undefined && query.response_mode !== "query")
    ? "invalid_request" : scope === null ? "invalid_scope" : null
  if (error || !scope || !state || typeof query.code_challenge !== "string")
    return { ok: false as const, redirect: callback(c, client.redirect, state, { error: error ?? "invalid_request" }) }
  return { ok: true as const, clientId: query.client_id as ClientId, label: client.label,
    redirectUri: client.redirect, state, scope, codeChallenge: query.code_challenge, resource: c.resource }
}
export function callback(c: OAuthConfig, redirectUri: string, state: string | null, params: { code: string } | { error: string }) {
  // Call only with an exact pre-registered URI. Recheck at the final redirect boundary.
  if (!Object.values(CLIENTS).some(client => client.redirect === redirectUri)) throw Error("Invalid callback")
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  if (state) url.searchParams.set("state", state)
  url.searchParams.set("iss", c.issuer)
  return url.href
}
export function oauthRedirect(url: string) {
  return new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } })
}
export async function boundedText(request: Request, maximum: number): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? 0)
  if (!Number.isFinite(length) || length > maximum || length < 0 || !request.body) return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let seen = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      seen += value.byteLength
      if (seen > maximum) { await reader.cancel(); return null }
      chunks.push(value)
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  } catch { return null }
}
export async function formFields(request: Request): Promise<Record<string, string> | null> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") return null
  const raw = await boundedText(request, FORM_LIMIT)
  if (raw === null) return null
  const fields = new URLSearchParams(raw)
  const out: Record<string, string> = Object.create(null)
  for (const [key, value] of fields) {
    if (Object.hasOwn(out, key)) return null
    out[key] = value
  }
  return out
}
export async function oauthOwner() {
  const session = await sessionClient()
  const user = await currentUser(session)
  if (!user) return null
  const workspace = await resolveUserWorkspace(session, user.id)
  if (!workspace || workspace.role !== "owner") return null
  const admin = adminClient()
  const { data, error } = await admin.from("workspaces").select("owner_id")
    .eq("id", workspace.workspaceId).maybeSingle()
  if (error || data?.owner_id !== user.id) return null
  return { ownerId: user.id, email: user.email ?? null, workspaceId: workspace.workspaceId, admin }
}
export async function beginConsent(c: OAuthConfig, authorization: Extract<ReturnType<typeof authorizationRequest>, { ok: true }>) {
  const owner = await oauthOwner()
  if (!owner) return null
  const { data, error } = await owner.admin.rpc("mcp_report_oauth_begin", {
    p_owner: owner.ownerId, p_workspace: owner.workspaceId, p_client: authorization.clientId,
    p_redirect: authorization.redirectUri, p_resource: c.resource, p_state: authorization.state,
    p_scope: authorization.scope, p_challenge: authorization.codeChallenge,
  })
  if (error || typeof data !== "string") return null
  return { requestId: data, email: owner.email, workspaceId: owner.workspaceId }
}
export async function consent(request: Request, c: OAuthConfig) {
  if (request.headers.get("origin") !== c.origin) return oauthError("invalid_request", 403)
  const fields = await formFields(request)
  if (!fields || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(fields.request_id ?? "") ||
    !["approve", "deny"].includes(fields.decision)) return oauthError("invalid_request")
  const owner = await oauthOwner()
  if (!owner) return oauthError("access_denied", 403)
  const code = issue(CODE_PREFIX)
  const { data, error } = await owner.admin.rpc("mcp_report_oauth_consent", {
    p_request: fields.request_id, p_owner: owner.ownerId, p_workspace: owner.workspaceId,
    p_resource: c.resource, p_approve: fields.decision === "approve", p_code: digest(code),
  })
  if (error || !data?.client || typeof data.state !== "string") return oauthError("invalid_request")
  const client = clientFor(data.client)
  if (!client || data.redirect !== client.redirect) return oauthError("invalid_request")
  return oauthRedirect(callback(c, client.redirect, data.state, fields.decision === "approve" ? { code } : { error: "access_denied" }))
}

export async function tokenExchange(request: Request, c: OAuthConfig) {
  const fields = await formFields(request)
  if (!fields || request.headers.has("authorization") || fields.client_secret !== undefined) return oauthError("invalid_request")
  const client = clientFor(fields.client_id)
  if (!client) return oauthError("invalid_client", 401)
  if (fields.resource !== c.resource) return oauthError("invalid_target")
  const access = issue(ACCESS_PREFIX), refresh = issue(REFRESH_PREFIX)
  const admin = adminClient()
  const common = { p_client: fields.client_id, p_resource: c.resource,
    p_access: digest(access), p_refresh: digest(refresh) }
  let result
  if (fields.grant_type === "authorization_code") {
    if (!validSecret(fields.code, CODE_PREFIX) || !validVerifier(fields.code_verifier) || fields.redirect_uri !== client.redirect)
      return oauthError("invalid_grant")
    result = await admin.rpc("mcp_report_oauth_exchange", { ...common, p_code: digest(fields.code),
      p_redirect: client.redirect, p_challenge: pkce(fields.code_verifier) })
  } else if (fields.grant_type === "refresh_token") {
    if (!validSecret(fields.refresh_token, REFRESH_PREFIX)) return oauthError("invalid_grant")
    const scope = fields.scope === undefined ? "" : reportScope(fields.scope)
    if (scope === null) return oauthError("invalid_scope")
    result = await admin.rpc("mcp_report_oauth_refresh", { ...common, p_old: digest(fields.refresh_token), p_scope: scope })
  } else return oauthError("unsupported_grant_type")
  if (result.error) return oauthError("temporarily_unavailable", 503)
  if (result.data !== "report" && result.data !== "report offline_access") return oauthError("invalid_grant")
  return oauthJson({ access_token: access, token_type: "Bearer", expires_in: 900, refresh_token: refresh, scope: result.data })
}

export async function revokeToken(request: Request, c: OAuthConfig) {
  const fields = await formFields(request)
  if (!fields || request.headers.has("authorization") || fields.client_secret !== undefined) return oauthError("invalid_request")
  if (!clientFor(fields.client_id)) return oauthError("invalid_client", 401)
  if (validSecret(fields.token, ACCESS_PREFIX) || validSecret(fields.token, REFRESH_PREFIX)) {
    const { error } = await adminClient().rpc("mcp_report_oauth_revoke", {
      p_client: fields.client_id, p_resource: c.resource, p_hash: digest(fields.token),
    })
    if (error) return oauthError("temporarily_unavailable", 503)
  }
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } })
}
export async function authenticateOAuthReport(request: Request, c: OAuthConfig, admin: SupabaseClient) {
  const raw = /^Bearer ([^ ]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]
  if (!validSecret(raw, ACCESS_PREFIX)) return null
  const { data, error } = await admin.rpc("mcp_report_oauth_authenticate", { p_resource: c.resource, p_hash: digest(raw) })
  if (error || !data || typeof data.id !== "string" || typeof data.workspace_id !== "string" ||
    typeof data.created_by !== "string" || typeof data.label !== "string") return null
  return { id: data.id, workspaceId: data.workspace_id, label: data.label, scopes: ["report"], createdBy: data.created_by,
    createdAt: null, agent: null } satisfies AuthenticatedAgentToken
}
