import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  connectWorkspaceGithub,
  disconnectWorkspaceGithub,
  getGithubConnectionView,
  updateWorkspaceGithubRepo,
} from "@/lib/github-connect-server"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const view = await getGithubConnectionView(adminClient(), {
    workspaceId: ctx.workspaceId,
    isOwner: Boolean(ctx.isOwner),
  })
  return NextResponse.json(view)
}

export async function POST(request: Request) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body")
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const admin = adminClient()
  if (typeof body.token === "string" && body.token.trim()) {
    const out = await connectWorkspaceGithub(admin, {
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      token: body.token,
      defaultRepo: body.defaultRepo,
    })
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status })
    return NextResponse.json(out.view)
  }

  if ("defaultRepo" in body) {
    const out = await updateWorkspaceGithubRepo(admin, {
      workspaceId: ctx.workspaceId,
      defaultRepo: body.defaultRepo,
    })
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status })
    return NextResponse.json(out.view)
  }

  return NextResponse.json({ error: "Provide `token` to connect or `defaultRepo` to update." }, { status: 400 })
}

export async function DELETE() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const out = await disconnectWorkspaceGithub(adminClient(), { workspaceId: ctx.workspaceId })
  if (!out.ok) return NextResponse.json({ error: "Could not disconnect GitHub" }, { status: 500 })

  const view = await getGithubConnectionView(adminClient(), {
    workspaceId: ctx.workspaceId,
    isOwner: Boolean(ctx.isOwner),
  })
  return NextResponse.json({ ok: true, view })
}
