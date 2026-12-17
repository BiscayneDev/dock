import { NextResponse } from "next/server"
import { payboxOwner } from "@/lib/paybox-owner"
import { adminClient } from "@/lib/tenancy"
import { revokePayboxBudget } from "@/lib/paybox-budget"
import { disconnectWorkspacePaybox } from "@/lib/paybox-workspace-server"
import { CONNECT_STATE_COOKIE } from "@/lib/paybox-connect"

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 })
  const ctx = await payboxOwner()
  if (!ctx) return NextResponse.json({ error: "Workspace owner required" }, { status: 403 })
  try {
    await revokePayboxBudget(ctx.supabase, ctx)
    const result = await disconnectWorkspacePaybox(adminClient(), ctx)
    if (!result.ok) throw new Error()
    const response = NextResponse.json({ ok: true })
    response.cookies.set(CONNECT_STATE_COOKIE, "", { maxAge: 0, path: "/api/paybox", httpOnly: true })
    return response
  } catch {
    return NextResponse.json({ error: "Could not confirm disconnection" }, { status: 503 })
  }
}

export const DELETE = POST
