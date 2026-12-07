// Pure workspace-membership policy. Deliberately import-free so `node --test`
// can type-strip and load this file directly (same pattern as lib/invites.ts).
// Nothing here reads env, cookies, the network, or a database.

export type WorkspaceRole = "owner" | "admin" | "member"

export interface WorkspaceMembership {
  workspaceId: string
  role: WorkspaceRole
  createdAt: string
}

export interface ActiveWorkspace {
  workspaceId: string
  role: WorkspaceRole
}

export interface ResolveInput {
  /** The workspace this user owns, if any. Ownership always wins. */
  ownedWorkspaceId: string | null | undefined
  memberships: readonly WorkspaceMembership[] | null | undefined
}

function isRole(value: unknown): value is WorkspaceRole {
  return value === "owner" || value === "admin" || value === "member"
}

function timestamp(value: string): number {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY
}

/**
 * Picks the workspace a signed-in person should act in.
 *
 * Rules, in order:
 *  1. An owned workspace wins, regardless of membership rows.
 *  2. Otherwise a single membership is the answer.
 *  3. Otherwise the newest membership wins; ties break on ascending
 *     workspaceId so the result never depends on query row order.
 *
 * Returns null when the person belongs to nothing.
 */
export function resolveActiveWorkspace(input: ResolveInput): ActiveWorkspace | null {
  const owned = typeof input.ownedWorkspaceId === "string" ? input.ownedWorkspaceId.trim() : ""
  if (owned) return { workspaceId: owned, role: "owner" }

  const byWorkspace = new Map<string, WorkspaceMembership>()
  for (const row of input.memberships ?? []) {
    if (!row || typeof row.workspaceId !== "string") continue
    const workspaceId = row.workspaceId.trim()
    if (!workspaceId || !isRole(row.role)) continue
    const existing = byWorkspace.get(workspaceId)
    // Duplicate rows for one workspace: keep the newest, then the first seen.
    if (!existing || timestamp(row.createdAt) > timestamp(existing.createdAt)) {
      byWorkspace.set(workspaceId, { workspaceId, role: row.role, createdAt: row.createdAt })
    }
  }

  const rows = [...byWorkspace.values()]
  if (rows.length === 0) return null
  if (rows.length === 1) return { workspaceId: rows[0].workspaceId, role: rows[0].role }

  rows.sort((a, b) => {
    const ta = timestamp(a.createdAt)
    const tb = timestamp(b.createdAt)
    if (ta !== tb) return ta < tb ? 1 : -1
    return a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0
  })
  return { workspaceId: rows[0].workspaceId, role: rows[0].role }
}

/** Owner and admin may mint invites. Member may not. */
export function canInvite(role: WorkspaceRole | null | undefined): boolean {
  return role === "owner" || role === "admin"
}

/** Owner and admin may change or remove members. Member may not. */
export function canManageMembers(role: WorkspaceRole | null | undefined): boolean {
  return role === "owner" || role === "admin"
}

/** Runtime guard for role values coming from the database. */
export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return isRole(value)
}
