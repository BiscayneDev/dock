import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  adminClient,
  currentUser,
  isMissingWorkspaceMembersError,
  resolveUserWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import { canManageMembers, isWorkspaceRole, type WorkspaceRole } from "@/lib/workspace-access"

export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface MemberRow {
  userId: string
  role: WorkspaceRole
  createdAt: string | null
  invitedBy: string | null
}

interface WorkspaceContext {
  admin: SupabaseClient
  userId: string
  workspaceId: string
  role: WorkspaceRole
  ownerId: string
}

type ContextFailure = { status: 400 | 401 | 403 | 404 | 500; error: string }

async function loadContext(): Promise<ContextFailure | WorkspaceContext> {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) return { status: 401, error: "Sign in required" }

  const resolved = await resolveUserWorkspace(supabase, user.id)
  if (!resolved) return { status: 403, error: "You are not a member of a workspace." }

  let admin: SupabaseClient
  try {
    admin = adminClient()
  } catch {
    return { status: 500, error: "Workspace members are unavailable." }
  }

  const { data: ws, error } = await admin
    .from("workspaces")
    .select("id, owner_id, created_at")
    .eq("id", resolved.workspaceId)
    .maybeSingle()
  if (error) return { status: 500, error: "Could not load the workspace." }
  if (!ws) return { status: 404, error: "Workspace not found." }

  return {
    admin,
    userId: user.id,
    workspaceId: resolved.workspaceId,
    role: resolved.role,
    ownerId: ws.owner_id as string,
  }
}

async function loadMemberRows(admin: SupabaseClient, workspaceId: string): Promise<MemberRow[] | null> {
  const { data, error } = await admin
    .from("workspace_members")
    .select("user_id, role, created_at, invited_by")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: true })
  if (error) {
    // Migration 0022 not applied: the owner-only view is the honest answer.
    return isMissingWorkspaceMembersError(error) ? [] : null
  }
  return (data ?? [])
    .map((row) => {
      const role = row.role
      if (!isWorkspaceRole(role) || typeof row.user_id !== "string") return null
      return {
        userId: row.user_id,
        role,
        createdAt: typeof row.created_at === "string" ? row.created_at : null,
        invitedBy: typeof row.invited_by === "string" ? row.invited_by : null,
      } satisfies MemberRow
    })
    .filter((row): row is MemberRow => row !== null)
}

async function decorate(
  admin: SupabaseClient,
  rows: MemberRow[],
  ownerId: string,
  ownerCreatedAt: string | null,
): Promise<Array<Record<string, unknown>>> {
  const merged = [...rows]
  if (!merged.some((row) => row.userId === ownerId)) {
    merged.unshift({ userId: ownerId, role: "owner", createdAt: ownerCreatedAt, invitedBy: null })
  }

  const ids = merged.map((row) => row.userId)
  const emails = new Map<string, string>()
  const names = new Map<string, string>()
  if (ids.length > 0) {
    const [{ data: users }, { data: profiles }] = await Promise.all([
      admin.from("users").select("id, email").in("id", ids),
      admin.from("profiles").select("user_id, display_name").in("user_id", ids),
    ])
    for (const row of users ?? []) {
      if (typeof row.id === "string" && typeof row.email === "string") emails.set(row.id, row.email)
    }
    for (const row of profiles ?? []) {
      if (typeof row.user_id === "string" && typeof row.display_name === "string" && row.display_name.trim()) {
        names.set(row.user_id, row.display_name.trim())
      }
    }
  }

  return merged.map((row) => ({
    userId: row.userId,
    role: row.userId === ownerId ? "owner" : row.role,
    displayName: names.get(row.userId) ?? null,
    email: emails.get(row.userId) ?? null,
    joinedAt: row.createdAt,
    invitedBy: row.invitedBy,
    isOwner: row.userId === ownerId,
  }))
}

/** GET: every member of the caller's workspace. Any member may read the roster. */
export async function GET() {
  const ctx = await loadContext()
  if ("status" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })

  const { data: ws } = await ctx.admin
    .from("workspaces")
    .select("created_at")
    .eq("id", ctx.workspaceId)
    .maybeSingle()
  const rows = await loadMemberRows(ctx.admin, ctx.workspaceId)
  if (rows === null) return NextResponse.json({ error: "Could not load members." }, { status: 500 })

  const members = await decorate(ctx.admin, rows, ctx.ownerId, (ws?.created_at as string | undefined) ?? null)
  return NextResponse.json({ members, viewerRole: ctx.role, workspaceId: ctx.workspaceId })
}

async function otherAdminExists(ctx: WorkspaceContext, excludeUserId: string): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("workspace_members")
    .select("user_id")
    .eq("workspace_id", ctx.workspaceId)
    .eq("role", "admin")
    .neq("user_id", excludeUserId)
    .limit(1)
  // Table missing means there are no other admins.
  return !error && (data ?? []).length > 0
}

/** PATCH { userId, role: "admin" | "member" }: owner/admin only. The owner row can never be changed. */
export async function PATCH(request: Request) {
  const ctx = await loadContext()
  if ("status" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  if (!canManageMembers(ctx.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can change roles." }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as { userId?: unknown; role?: unknown } | null
  const target = typeof body?.userId === "string" ? body.userId.trim() : ""
  const role = body?.role
  if (!UUID.test(target)) return NextResponse.json({ error: "A valid user id is required." }, { status: 400 })
  if (role !== "admin" && role !== "member") {
    return NextResponse.json({ error: "Role must be admin or member." }, { status: 400 })
  }
  if (target === ctx.ownerId) {
    return NextResponse.json({ error: "The workspace owner's role cannot be changed." }, { status: 403 })
  }

  const { data: existing, error: readError } = await ctx.admin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", ctx.workspaceId)
    .eq("user_id", target)
    .maybeSingle()
  if (readError) return NextResponse.json({ error: "Could not load the member." }, { status: 500 })
  if (!existing) return NextResponse.json({ error: "That person is not a member of this workspace." }, { status: 404 })

  if (existing.role === "admin" && role === "member" && target === ctx.userId) {
    if (!(await otherAdminExists(ctx, ctx.userId))) {
      return NextResponse.json(
        { error: "You are the last admin. Promote someone else before changing your own role." },
        { status: 400 },
      )
    }
  }

  const { data, error } = await ctx.admin
    .from("workspace_members")
    .update({ role })
    .eq("workspace_id", ctx.workspaceId)
    .eq("user_id", target)
    .select("user_id, role, created_at")
    .single()
  if (error || !data) return NextResponse.json({ error: "Could not update the member." }, { status: 500 })

  return NextResponse.json({
    member: {
      userId: data.user_id as string,
      role: data.role as WorkspaceRole,
      joinedAt: (data.created_at as string | null) ?? null,
      isOwner: false,
    },
  })
}

/** DELETE ?userId=: owner/admin only. The owner can never be removed. */
export async function DELETE(request: Request) {
  const ctx = await loadContext()
  if ("status" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  if (!canManageMembers(ctx.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can remove members." }, { status: 403 })
  }

  const target = (new URL(request.url).searchParams.get("userId") ?? "").trim()
  if (!UUID.test(target)) return NextResponse.json({ error: "A valid user id is required." }, { status: 400 })
  if (target === ctx.ownerId) {
    return NextResponse.json({ error: "The workspace owner cannot be removed." }, { status: 403 })
  }

  const { data: existing, error: readError } = await ctx.admin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", ctx.workspaceId)
    .eq("user_id", target)
    .maybeSingle()
  if (readError) return NextResponse.json({ error: "Could not load the member." }, { status: 500 })
  if (!existing) return NextResponse.json({ error: "That person is not a member of this workspace." }, { status: 404 })

  if (existing.role === "admin" && target === ctx.userId) {
    if (!(await otherAdminExists(ctx, ctx.userId))) {
      return NextResponse.json(
        { error: "You are the last admin. Promote someone else before removing yourself." },
        { status: 400 },
      )
    }
  }

  const { error } = await ctx.admin
    .from("workspace_members")
    .delete()
    .eq("workspace_id", ctx.workspaceId)
    .eq("user_id", target)
  if (error) return NextResponse.json({ error: "Could not remove the member." }, { status: 500 })

  return NextResponse.json({ ok: true })
}
