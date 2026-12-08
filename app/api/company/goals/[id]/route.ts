import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import {
  deleteGoalForContext,
  getGoalForContext,
  mergeGoalPatch,
  upsertGoalForContext,
  type Goal,
} from "@/lib/goals-store"

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const body = await request.json() as Partial<Goal>

  const ctx = await assistantContext()
  const current = await getGoalForContext(ctx, id)

  if (!current) {
    return NextResponse.json({ error: "Goal not found" }, { status: 404 })
  }

  const next = mergeGoalPatch(current, body)
  await upsertGoalForContext(ctx, next)

  return NextResponse.json(next)
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const ctx = await assistantContext()
  const deleted = await deleteGoalForContext(ctx, id)

  if (!deleted) {
    return NextResponse.json({ error: "Goal not found" }, { status: 404 })
  }

  return NextResponse.json({ ok: true })
}
