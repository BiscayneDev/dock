import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { clearConnection } from "@/lib/paybox"
import { disconnectWorkspacePaybox } from "@/lib/paybox-workspace-server"

export const dynamic = "force-dynamic"

export async function POST() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  try {
    await disconnectWorkspacePaybox(adminClient(), { workspaceId: ctx.workspaceId })
    if (ctx.isOwner) {
      await clearConnection().catch(() => null)
    }
    return NextResponse.json({ ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to disconnect"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export const DELETE = POST
