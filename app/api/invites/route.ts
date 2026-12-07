import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  adminClient,
  currentUser,
  hashToken,
  isMissingInvitesWorkspaceColumnError,
  newInviteToken,
  resolveUserWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import { MAX_INVITES_LISTED, inviteShareUrl, inviteTtlMs, isAlreadyRegisteredError, normalizeInviteEmail } from "@/lib/invites"
import { canInvite, type WorkspaceRole } from "@/lib/workspace-access"

export const dynamic = "force-dynamic"

interface GateOk {
  email: string
  userId: string
  workspaceId: string | null
  role: WorkspaceRole
}

type GateFailure = { status: 401 | 403; error: string }

const INVITE_COLUMNS = "id, email, created_at, expires_at, used_at"

/**
 * Owner/admin gate, independent of proxy.ts. A member of the workspace gets 403.
 * Before migration 0022 (or before onboarding has created a workspace) the old
 * DOCK_OWNER_EMAIL check still authorizes the instance owner.
 */
async function inviteGate(): Promise<GateFailure | GateOk> {
  let email: string | null = null
  let userId: string | null = null
  let supabase: SupabaseClient | null = null
  try {
    supabase = await sessionClient()
    const user = await currentUser(supabase)
    if (user?.email) {
      email = user.email.toLowerCase()
      userId = user.id
    }
  } catch {
    return { status: 401, error: "Sign in required" }
  }
  if (!email || !userId || !supabase) return { status: 401, error: "Sign in required" }

  const resolved = await resolveUserWorkspace(supabase, userId)
  if (resolved && canInvite(resolved.role)) {
    return { email, userId, workspaceId: resolved.workspaceId, role: resolved.role }
  }
  if (resolved) {
    return { status: 403, error: "Only workspace owners and admins can manage invites." }
  }

  const configured = (process.env.DOCK_OWNER_EMAIL ?? "").trim().toLowerCase()
  if (configured && email === configured) {
    return { email, userId, workspaceId: null, role: "owner" }
  }
  return { status: 403, error: "Only the workspace owner can manage invites." }
}

/** Newest invites first, without tokens or hashes. Scoped to the caller's workspace when known. */
export async function GET() {
  const gate = await inviteGate()
  if ("status" in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })

  try {
    const admin = adminClient()
    const base = () => admin.from("invites").select(INVITE_COLUMNS)
    let result
    if (gate.workspaceId) {
      result = await base()
        .eq("workspace_id", gate.workspaceId)
        .order("created_at", { ascending: false })
        .limit(MAX_INVITES_LISTED)
    } else {
      result = await base().order("created_at", { ascending: false }).limit(MAX_INVITES_LISTED)
    }
    if (result.error && gate.workspaceId && isMissingInvitesWorkspaceColumnError(result.error)) {
      // Migration 0022 not applied: legacy list was unscoped, so keep it working.
      result = await base().order("created_at", { ascending: false }).limit(MAX_INVITES_LISTED)
    }
    if (result.error) return NextResponse.json({ error: "Could not load invites." }, { status: 500 })
    return NextResponse.json({
      invites: (result.data ?? []).map((row) => ({
        id: row.id as string,
        email: row.email as string,
        createdAt: row.created_at as string,
        expiresAt: row.expires_at as string,
        usedAt: (row.used_at as string | null) ?? null,
      })),
    })
  } catch {
    return NextResponse.json({ error: "Could not load invites." }, { status: 500 })
  }
}

/**
 * Creates a one-use invite for the caller's workspace. The plaintext token
 * appears only in this response's `url`; the database stores only its SHA-256.
 *
 * Duplicate policy: while an unused, unexpired invite exists for the same email,
 * return 409 instead of issuing another link. An optional numeric `days` in the
 * body overrides the 7-day default.
 */
export async function POST(request: Request) {
  const gate = await inviteGate()
  if ("status" in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })

  const body = (await request.json().catch(() => null)) as { email?: unknown; days?: unknown } | null
  const email = normalizeInviteEmail(body?.email)
  if (!email.ok) return NextResponse.json({ error: email.error }, { status: 400 })
  const ttl = inviteTtlMs(body?.days)
  if (!ttl.ok) return NextResponse.json({ error: ttl.error }, { status: 400 })

  const token = newInviteToken()
  let origin: string
  try {
    origin = new URL(request.url).origin
  } catch {
    return NextResponse.json({ error: "Could not build the invite link." }, { status: 500 })
  }
  const link = inviteShareUrl(origin, token)
  if (!link.ok) return NextResponse.json({ error: "Could not build the invite link." }, { status: 500 })

  const now = new Date().toISOString()
  const expiresAt = new Date(Date.now() + ttl.value).toISOString()

  try {
    const admin = adminClient()
    const { data: active } = await admin
      .from("invites")
      .select("id")
      .eq("email", email.value)
      .is("used_at", null)
      .gt("expires_at", now)
      .limit(1)
    if (active && active.length > 0) {
      return NextResponse.json(
        { error: "An active invite already exists for this email. Wait for it to expire, or send the existing link." },
        { status: 409 },
      )
    }

    // Supabase Auth has signup disabled instance-wide. The OTP step can only sign in
    // an EXISTING account, so inviting must provision the auth user first. Idempotent:
    // an address that is already registered is exactly the desired end state.
    const { error: provisionError } = await admin.auth.admin.createUser({
      email: email.value,
      email_confirm: true,
    })
    if (provisionError && !isAlreadyRegisteredError(provisionError.message)) {
      return NextResponse.json({ error: "Could not provision the invited account." }, { status: 502 })
    }

    const payload: Record<string, unknown> = {
      email: email.value,
      token_hash: hashToken(token),
      invited_by: gate.email,
      expires_at: expiresAt,
    }
    if (gate.workspaceId) payload.workspace_id = gate.workspaceId

    let inserted = await admin.from("invites").insert(payload).select("id, email, expires_at").single()
    if (inserted.error && gate.workspaceId && isMissingInvitesWorkspaceColumnError(inserted.error)) {
      // Migration 0022 not applied: create the legacy row so invites still work.
      delete payload.workspace_id
      inserted = await admin.from("invites").insert(payload).select("id, email, expires_at").single()
    }
    const { data, error } = inserted
    if (error || !data) return NextResponse.json({ error: "Could not create the invite." }, { status: 500 })

    return NextResponse.json(
      { invite: { id: data.id as string, email: data.email as string, expiresAt: data.expires_at as string }, url: link.value },
      { status: 201 },
    )
  } catch {
    return NextResponse.json({ error: "Could not create the invite." }, { status: 500 })
  }
}
