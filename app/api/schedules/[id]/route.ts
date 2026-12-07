import { NextResponse } from "next/server"
import { readFile, writeFile, mkdir } from "fs/promises"
import { join, dirname } from "path"
import { calculateNextRun, type AgentSchedule } from "@/lib/schedules"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  changesScheduleTiming,
  deleteSchedule,
  isMissingSchedulesTableError,
  getSchedule,
  supabaseConfigured,
  updateSchedule,
} from "@/lib/schedule-store"

const DATA_PATH = join(process.cwd(), "data", "schedules.json")

// Local dev / single-instance fallback, identical to the pre-0024 file behavior.
async function readSchedules(): Promise<AgentSchedule[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    return JSON.parse(raw) as AgentSchedule[]
  } catch {
    return []
  }
}

async function writeSchedules(schedules: AgentSchedule[]): Promise<void> {
  await mkdir(dirname(DATA_PATH), { recursive: true })
  await writeFile(DATA_PATH, JSON.stringify(schedules, null, 2), "utf-8")
}

// PATCH — update a schedule (toggle enabled, change config). Scoped to (workspace_id, id).
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  try {
    const body = await request.json() as Partial<AgentSchedule>
    const ctx = await assistantContext()

    if (ctx && supabaseConfigured()) {
      const admin = adminClient()
      const current = await getSchedule(admin, ctx.workspaceId, id)
      if (!current) {
        return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
      }

      const patch: Partial<AgentSchedule> = { ...body }
      // Recalculate the next run when the schedule's timing changed.
      if (changesScheduleTiming(body)) {
        patch.nextRunAt = calculateNextRun({ ...current, ...body, id: current.id }).toISOString()
      }

      const updated = await updateSchedule(admin, ctx.workspaceId, id, patch)
      if (!updated) {
        return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
      }
      return NextResponse.json(updated)
    }

    const schedules = await readSchedules()
    const idx = schedules.findIndex((s) => s.id === id)
    if (idx === -1) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
    }

    const updated = { ...schedules[idx], ...body }
    // Recalculate next run if frequency/hour/day changed
    if (changesScheduleTiming(body)) {
      updated.nextRunAt = calculateNextRun(updated).toISOString()
    }
    schedules[idx] = updated
    await writeSchedules(schedules)

    return NextResponse.json(updated)
  } catch (err) {
    if (isMissingSchedulesTableError(err as { message?: string })) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
    }
    return NextResponse.json({ error: "Failed to update" }, { status: 500 })
  }
}

// DELETE — remove a schedule scoped to (workspace_id, id).
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  try {
    const ctx = await assistantContext()

    if (ctx && supabaseConfigured()) {
      const removed = await deleteSchedule(adminClient(), ctx.workspaceId, id)
      if (!removed) {
        return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
      }
      return NextResponse.json({ ok: true })
    }

    const schedules = await readSchedules()
    const filtered = schedules.filter((s) => s.id !== id)
    if (filtered.length === schedules.length) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
    }
    await writeSchedules(filtered)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (isMissingSchedulesTableError(err as { message?: string })) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 })
    }
    return NextResponse.json({ error: "Failed to delete" }, { status: 500 })
  }
}
