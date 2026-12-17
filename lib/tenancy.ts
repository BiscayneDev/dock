import { createHash, randomBytes } from "crypto"
import { cookies } from "next/headers"
import { createServerClient } from "@supabase/ssr"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import type { User } from "@supabase/supabase-js"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import { tokenScoping } from "@/lib/token-scoping"
import {
  isWorkspaceRole,
  resolveActiveWorkspace,
  type ActiveWorkspace,
  type WorkspaceMembership,
  type WorkspaceRole,
} from "@/lib/workspace-access"

// Tenancy helpers (P1). Session client = the signed-in user, RLS applies.
// Admin client = service role, bypasses RLS; server-only, never sent to browsers.

export const CHIEF_ROLE = "Chief of Staff"
export const CHIEF_RUNTIME_AGENT = CHIEF_RUNTIME_KEY
export { DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
export const DEFAULT_CHIEF_PERSONA =
  "You are the user's Chief of Staff. You coordinate their projects, keep track of what matters, and answer directly. " +
  "Be concise, say when you are unsure, and ask before taking any action that spends money or changes an account."

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 '\-]{1,23}$/
const RESERVED_NAMES = new Set(["unassigned", "system", "dock"])

export function sessionClient(): Promise<SupabaseClient> {
  return cookies().then((jar) => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    return createServerClient(url, anon, {
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (items) => {
          try {
            items.forEach(({ name, value, options }) => jar.set(name, value, options))
          } catch {
            // Read-only context (server component): the proxy refreshes the session.
          }
        },
      },
    }) as unknown as SupabaseClient
  })
}

export function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error("Supabase service role is not configured")
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export async function currentUser(supabase: SupabaseClient): Promise<User | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user ?? null
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

/**
 * Workspace binding for DOCK_AGENT_TOKEN machine clients. Superuser behavior is
 * kept for single-tenant (single-workspace) deployments; multi-workspace
 * deployments fail closed ("forbidden") instead of binding to the first
 * workspace. Returns "forbidden" also when no workspace exists at all.
 */
export async function agentTokenWorkspace(): Promise<{ workspaceId: string } | "forbidden"> {
  const admin = adminClient()
  const { count, error } = await admin.from("workspaces").select("id", { count: "exact", head: true })
  if (error || tokenScoping(count ?? Number.NaN) === "reject") return "forbidden"
  const { data: ws } = await admin
    .from("workspaces")
    .select("id, owner_id")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()
  return ws ? { workspaceId: ws.id as string } : "forbidden"
}

export function newInviteToken(): string {
  return randomBytes(32).toString("base64url")
}

interface SupabaseErrorLike {
  code?: string | null
  message?: string | null
}

/**
 * True when a read/write failed because migration 0022 has not been applied yet.
 * Callers degrade to the single-owner path instead of returning a 500.
 */
export function isMissingWorkspaceMembersError(error: SupabaseErrorLike | null | undefined): boolean {
  if (!error) return false
  if (error.code === "42P01") return true
  return /workspace_members/i.test(error.message ?? "")
}

/** True when public.invites does not have the workspace_id column yet. */
export function isMissingInvitesWorkspaceColumnError(error: SupabaseErrorLike | null | undefined): boolean {
  if (!error) return false
  if (error.code === "42703") return true
  return /workspace_id/i.test(error.message ?? "") && /column|does not exist/i.test(error.message ?? "")
}

function toMembership(row: Record<string, unknown>): WorkspaceMembership | null {
  const workspaceId = typeof row.workspace_id === "string" ? row.workspace_id : ""
  const role = row.role
  if (!workspaceId || !isWorkspaceRole(role)) return null
  return {
    workspaceId,
    role,
    createdAt: typeof row.created_at === "string" ? row.created_at : "",
  }
}

function adminOrNull(): SupabaseClient | null {
  try {
    return adminClient()
  } catch {
    return null
  }
}

/**
 * Resolves the workspace (and role) a signed-in user should act in.
 *
 * Reads workspace_members through the service-role client so RLS cannot hide a
 * membership, and always checks workspaces.owner_id first so the current
 * single-owner deployment behaves exactly as before. Missing migration 0022
 * degrades to the owner-only lookup instead of throwing.
 */
export async function resolveUserWorkspace(
  supabase: SupabaseClient,
  userId: string,
): Promise<ActiveWorkspace | null> {
  const roster = adminOrNull() ?? supabase

  let ownedWorkspaceId: string | null = null
  try {
    const { data } = await roster.from("workspaces").select("id").eq("owner_id", userId).maybeSingle()
    ownedWorkspaceId = (data?.id as string | undefined) ?? null
  } catch {
    ownedWorkspaceId = null
  }

  let memberships: WorkspaceMembership[] = []
  try {
    const { data, error } = await roster
      .from("workspace_members")
      .select("workspace_id, role, created_at")
      .eq("user_id", userId)
    if (!error) {
      memberships = (data ?? [])
        .map((row) => toMembership(row as Record<string, unknown>))
        .filter((row): row is WorkspaceMembership => row !== null)
    }
  } catch {
    memberships = []
  }

  return resolveActiveWorkspace({ ownedWorkspaceId, memberships })
}

/** Membership-aware workspace id for the signed-in user. Null when they belong to nothing. */
export async function loadWorkspaceId(supabase: SupabaseClient, userId: string): Promise<string | null> {
  const resolved = await resolveUserWorkspace(supabase, userId)
  return resolved?.workspaceId ?? null
}

/**
 * Role for a user inside one workspace: workspace owner wins, otherwise the
 * workspace_members row. Null when the user is not a member (or the table is
 * missing, which callers treat as "legacy single-owner").
 */
export async function loadWorkspaceRole(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  try {
    const { data: ws } = await admin.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle()
    if (ws && ws.owner_id === userId) return "owner"
  } catch {
    // Fall through to the membership row.
  }

  try {
    const { data, error } = await admin
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .maybeSingle()
    if (error) return null
    return isWorkspaceRole(data?.role) ? data.role : null
  } catch {
    return null
  }
}

/** Best effort: an owner row in workspace_members. Ignored until migration 0022 is applied. */
async function ensureOwnerMembership(workspaceId: string, userId: string): Promise<void> {
  try {
    const admin = adminOrNull()
    if (!admin) return
    await admin
      .from("workspace_members")
      .upsert({ workspace_id: workspaceId, user_id: userId, role: "owner" }, { onConflict: "workspace_id,user_id" })
  } catch {
    // The table may not exist yet; the owner lookup still resolves this workspace.
  }
}

/**
 * Create the app user, profile and (one) workspace for a signed-in user if missing.
 * A user who already belongs to a workspace (as owner or invited member) gets that
 * workspace back instead of being handed a new empty owned one, which would
 * otherwise shadow their membership in resolveUserWorkspace. RLS: own rows only.
 */
export async function ensureWorkspace(supabase: SupabaseClient, user: User): Promise<{ id: string; role: WorkspaceRole }> {
  const email = (user.email ?? "").toLowerCase()
  const { error: userErr } = await supabase.from("users").upsert({ id: user.id, email }, { onConflict: "id" })
  if (userErr) throw new Error(`users: ${userErr.message}`)
  await supabase.from("profiles").upsert({ user_id: user.id }, { onConflict: "user_id", ignoreDuplicates: true })

  const resolved = await resolveUserWorkspace(supabase, user.id)
  if (resolved) {
    if (resolved.role === "owner") await ensureOwnerMembership(resolved.workspaceId, user.id)
    return { id: resolved.workspaceId, role: resolved.role }
  }

  const { data, error } = await supabase
    .from("workspaces")
    .insert({ owner_id: user.id })
    .select("id")
    .single()
  if (error || !data) throw new Error(`workspaces: ${error?.message ?? "insert failed"}`)
  await ensureOwnerMembership(data.id as string, user.id)
  return { id: data.id as string, role: "owner" }
}

export interface ChiefRecord {
  id: string
  displayName: string
  role: string
  runtimeAgent: string
}

export interface WorkspaceState {
  workspaceId: string
  building: string
  mainGoal: string
  projects: Array<{ id: string; name: string; goal: string }>
  agents: Array<{ id: string; kind: string; displayName: string; role: string; runtimeAgent: string }>
  chief: ChiefRecord | null
}

export async function loadWorkspaceState(supabase: SupabaseClient, workspaceId: string): Promise<WorkspaceState> {
  const [ws, projects, agents] = await Promise.all([
    supabase.from("workspaces").select("id, building, main_goal").eq("id", workspaceId).single(),
    supabase.from("projects").select("id, name, goal").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("agents").select("id, kind, display_name, role, runtime_agent").eq("workspace_id", workspaceId).order("created_at"),
  ])
  if (ws.error || !ws.data) throw new Error(`workspace: ${ws.error?.message ?? "not found"}`)
  const agentRows = (agents.data ?? []).map((a) => ({
    id: a.id as string,
    kind: a.kind as string,
    displayName: a.display_name as string,
    role: a.role as string,
    runtimeAgent: a.runtime_agent as string,
  }))
  const chief = agentRows.find((a) => a.kind === "chief_of_staff") ?? null
  return {
    workspaceId,
    building: (ws.data.building as string) ?? "",
    mainGoal: (ws.data.main_goal as string) ?? "",
    projects: (projects.data ?? []).map((p) => ({ id: p.id as string, name: p.name as string, goal: p.goal as string })),
    agents: agentRows,
    chief: chief ? { id: chief.id, displayName: chief.displayName, role: chief.role, runtimeAgent: chief.runtimeAgent } : null,
  }
}

/** Returns an error message, or null when the Chief of Staff name is valid. Uniqueness is enforced by the DB index too. */
export function validateAgentName(raw: string): string | null {
  const name = raw.trim()
  if (!NAME_PATTERN.test(name)) {
    return "Use 2 to 24 letters, numbers, spaces, hyphens or apostrophes, starting with a letter."
  }
  if (RESERVED_NAMES.has(name.toLowerCase())) return "That name is reserved. Pick another."
  return null
}
