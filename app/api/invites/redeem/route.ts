import { NextResponse } from "next/server"
import {
  adminClient,
  currentUser,
  ensureWorkspace,
  hashToken,
  isMissingInvitesWorkspaceColumnError,
  isMissingWorkspaceMembersError,
  sessionClient,
} from "@/lib/tenancy"

export const dynamic = "force-dynamic"

interface InviteRow {
  id: string
  email: string
  used_at: string | null
  expires_at: string
  invited_by: string | null
  workspace_id: string | null
}

async function loadInvite(admin: ReturnType<typeof adminClient>, tokenHash: string): Promise<InviteRow | null> {
  const scoped = await admin
    .from("invites")
    .select("id, email, used_at, expires_at, invited_by, workspace_id")
    .eq("token_hash", tokenHash)
    .maybeSingle()
  if (!scoped.error) {
    const row = scoped.data as Record<string, unknown> | null
    if (!row) return null
    return {
      id: row.id as string,
      email: row.email as string,
      used_at: (row.used_at as string | null) ?? null,
      expires_at: row.expires_at as string,
      invited_by: (row.invited_by as string | null) ?? null,
      workspace_id: typeof row.workspace_id === "string" ? row.workspace_id : null,
    }
  }
  if (!isMissingInvitesWorkspaceColumnError(scoped.error)) return null

  // Migration 0022 not applied: redeem through the legacy single-owner path.
  const legacy = await admin
    .from("invites")
    .select("id, email, used_at, expires_at, invited_by")
    .eq("token_hash", tokenHash)
    .maybeSingle()
  const row = legacy.data as Record<string, unknown> | null
  if (legacy.error || !row) return null
  return {
    id: row.id as string,
    email: row.email as string,
    used_at: (row.used_at as string | null) ?? null,
    expires_at: row.expires_at as string,
    invited_by: (row.invited_by as string | null) ?? null,
    workspace_id: null,
  }
}

/** The inviter is stored as the invite creator's email; resolve it to an app user id when possible. */
async function resolveInviterId(admin: ReturnType<typeof adminClient>, email: string | null): Promise<string | null> {
  if (!email) return null
  try {
    const { data } = await admin
      .from("users")
      .select("id")
      .eq("email", email.toLowerCase())
      .limit(1)
    const row = (data ?? [])[0] as { id?: string } | undefined
    return row?.id ?? null
  } catch {
    return null
  }
}

// Redeems an invite token for the signed-in user. The token must match the user's email.
// Public to the proxy only for signed-in users (see SIGNED_IN_PATHS in proxy.ts).
export async function POST(request: Request) {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user || !user.email) return NextResponse.json({ error: "Not signed in" }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { token?: unknown } | null
  const token = typeof body?.token === "string" ? body.token.trim() : ""
  if (!token || token.length > 200) return NextResponse.json({ error: "Invite link is not valid." }, { status: 400 })

  const email = user.email.toLowerCase()
  const admin = adminClient()
  const invite = await loadInvite(admin, hashToken(token))

  const expired = invite ? new Date(invite.expires_at).getTime() <= Date.now() : true
  // The email check is what stops a leaked link from joining the inviter's workspace under another account.
  if (!invite || invite.email !== email || invite.used_at || expired) {
    return NextResponse.json({ error: "This invite is not valid for this account, or has expired." }, { status: 403 })
  }

  // Mark used first, only if still unused (guards against double redemption).
  const { data: claimed } = await admin
    .from("invites")
    .update({ used_at: new Date().toISOString() })
    .eq("id", invite.id)
    .is("used_at", null)
    .select("id")
  if (!claimed || claimed.length === 0) {
    return NextResponse.json({ error: "This invite has already been used." }, { status: 403 })
  }

  const { error } = await admin
    .from("beta_allowlist")
    .upsert({ email, added_by: "invite", revoked_at: null }, { onConflict: "email" })
  if (error) return NextResponse.json({ error: "Could not activate your account." }, { status: 500 })

  if (invite.workspace_id) {
    const invitedBy = await resolveInviterId(admin, invite.invited_by)
    // The invitee needs app rows for RLS-scoped reads and for the members list.
    await admin.from("users").upsert({ id: user.id, email }, { onConflict: "id" })
    await admin.from("profiles").upsert({ user_id: user.id }, { onConflict: "user_id", ignoreDuplicates: true })

    // ignoreDuplicates keeps a pre-existing admin/owner role intact if the row already exists.
    const { error: joinError } = await admin
      .from("workspace_members")
      .upsert(
        { workspace_id: invite.workspace_id, user_id: user.id, role: "member", invited_by: invitedBy },
        { onConflict: "workspace_id,user_id", ignoreDuplicates: true },
      )
    if (!joinError) return NextResponse.json({ ok: true, workspaceId: invite.workspace_id })
    if (!isMissingWorkspaceMembersError(joinError)) {
      return NextResponse.json({ error: "Could not add you to the workspace." }, { status: 500 })
    }
    // Table missing: fall through to the legacy path rather than leaving the user with no workspace.
  }

  await ensureWorkspace(supabase, user)
  return NextResponse.json({ ok: true })
}
