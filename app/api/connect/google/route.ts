import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  disconnectWorkspaceGoogle,
  getGoogleConnectionView,
} from "@/lib/google-connect-server"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const view = await getGoogleConnectionView(adminClient(), {
    workspaceId: ctx.workspaceId,
  })
  return NextResponse.json(view)
}

export async function DELETE() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const out = await disconnectWorkspaceGoogle(adminClient(), {
    workspaceId: ctx.workspaceId,
  })
  if (!out.ok) {
    return NextResponse.json({ error: "Could not disconnect Google Workspace" }, { status: 500 })
  }
  const view = await getGoogleConnectionView(adminClient(), {
    workspaceId: ctx.workspaceId,
  })
  return NextResponse.json({ ok: true, view })
}
