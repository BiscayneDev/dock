import { NextResponse } from "next/server"
import { randomBytes } from "crypto"
import { createHash } from "crypto"
import { adminClient, currentUser, ensureWorkspace, sessionClient } from "@/lib/tenancy"
import { AGENT_TOKEN_PREFIX, REPORT_TOKEN_PREFIX, normalizeScopes } from "@/lib/agent-token-rules"

export const dynamic = "force-dynamic"

/**
 * Mint and revoke workspace-scoped agent tokens for the MCP endpoint (/api/mcp).
 * The plaintext token is returned exactly once, on creation.
 */

async function ownedWorkspace() {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const
  const workspace = await ensureWorkspace(supabase, user)
  // A membership can still say owner after workspace ownership changes.
  const forbidden = () => ({ error: NextResponse.json({ error: "Workspace owner required" }, { status: 403 }) })
  if (workspace.role !== "owner") return forbidden()
  const { data, error } = await adminClient().from("workspaces").select("owner_id").eq("id", workspace.id).maybeSingle()
  if (error || data?.owner_id !== user.id) return forbidden()
  return { user, workspaceId: workspace.id } as const
}

export async function GET() {
  const ctx = await ownedWorkspace()
  if ("error" in ctx) return ctx.error

  const admin = adminClient()
  const { data, error } = await admin
    .from("workspace_agent_tokens")
    .select("id, label, scopes, created_at, last_used_at, revoked_at")
    .eq("workspace_id", ctx.workspaceId)
    .order("created_at", { ascending: false })
    .limit(50)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ tokens: data ?? [] })
}

export async function POST(request: Request) {
  const ctx = await ownedWorkspace()
  if ("error" in ctx) return ctx.error

  let body: Record<string, unknown> = {}
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    body = {}
  }
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) : ""
  const scopes = normalizeScopes(body.scopes)
  if (scopes.includes("report") && scopes.length !== 1) {
    return NextResponse.json({ error: "Issue a dedicated report-only token" }, { status: 400 })
  }

  const prefix = scopes.includes("report") ? REPORT_TOKEN_PREFIX : AGENT_TOKEN_PREFIX
  const token = `${prefix}${randomBytes(32).toString("base64url")}`
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex")

  const admin = adminClient()
  const { data, error } = await admin
    .from("workspace_agent_tokens")
    .insert({
      workspace_id: ctx.workspaceId,
      label: label || "agent",
      token_hash: tokenHash,
      scopes,
      created_by: ctx.user.id,
    })
    .select("id, label, scopes, created_at")
    .single()
  if (error || !data) {
    return NextResponse.json({ error: error?.message ?? "insert failed" }, { status: 500 })
  }

  return NextResponse.json(
    {
      token,
      record: data,
      mcp: {
        url: `${new URL(request.url).origin}/api/mcp`,
        header: `Authorization: Bearer ${token}`,
        hint: "Shown once. Store it in the client's MCP config; revoke from Settings if leaked.",
      },
    },
    { status: 201 },
  )
}

export async function DELETE(request: Request) {
  const ctx = await ownedWorkspace()
  if ("error" in ctx) return ctx.error

  const id = new URL(request.url).searchParams.get("id")?.trim() ?? ""
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 })

  const admin = adminClient()
  const { error } = await admin
    .from("workspace_agent_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("workspace_id", ctx.workspaceId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
