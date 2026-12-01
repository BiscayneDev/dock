import { NextRequest, NextResponse } from "next/server"
import { assistantContext, isUuid } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  addSpecialistCraftLesson,
  deleteSpecialistCraftLesson,
  listSpecialistCraftLessons,
} from "@/lib/specialist-craft-server"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const agentKey = request.nextUrl.searchParams.get("agent")
  const lessons = await listSpecialistCraftLessons(adminClient(), {
    workspaceId: ctx.workspaceId,
    agentKey,
    limit: 50,
  })

  return NextResponse.json({ lessons }, { headers: { "Cache-Control": "no-store" } })
}

export async function POST(request: NextRequest) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body")
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Malformed JSON body" }, { status: 400 })
  }

  const rule = typeof body.rule === "string" ? body.rule : ""
  const agentKey = typeof body.agentKey === "string" ? body.agentKey : "team"

  const res = await addSpecialistCraftLesson(adminClient(), {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.userId,
    agentKey,
    rule,
  })
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: 400 })
  }

  return NextResponse.json({ lesson: res.lesson }, { status: 201 })
}

export async function DELETE(request: NextRequest) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const id = request.nextUrl.searchParams.get("id") ?? ""
  if (!isUuid(id)) {
    return NextResponse.json({ error: "Valid lesson id required" }, { status: 400 })
  }

  const deleted = await deleteSpecialistCraftLesson(adminClient(), {
    workspaceId: ctx.workspaceId,
    id,
  })
  if (!deleted) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 })
  }

  return NextResponse.json({ ok: true })
}
