import { NextResponse } from "next/server"
import { readFile, writeFile, mkdir } from "fs/promises"
import { join, dirname } from "path"
import { randomUUID } from "crypto"
import { calculateNextRun, type AgentSchedule } from "@/lib/schedules"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  insertSchedule,
  isMissingSchedulesTableError,
  listSchedules,
  supabaseConfigured,
} from "@/lib/schedule-store"

const DATA_PATH = join(process.cwd(), "data", "schedules.json")

// Local dev / single-instance fallback: schedules.json when Supabase (or a tenancy context) is absent.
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

/**
 * GET /api/schedules
 *
 * The caller's workspace schedules, most recently updated first. Never returns another
 * workspace's rows: the query is keyed on the caller's resolved workspace and RLS enforces the
 * same boundary. Without Supabase (or without a session context) it falls back to the local
 * JSON file, which is the pre-0024 behavior for local dev.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (ctx && !ctx.isOwner) {
    return NextResponse.json([])
  }

  if (ctx && supabaseConfigured()) {
    try {
      const schedules = await listSchedules(adminClient(), ctx.workspaceId)
      return NextResponse.json(schedules)
    } catch (err) {
      if (isMissingSchedulesTableError(err as { message?: string })) {
        // Migration 0024 not applied yet: return nothing rather than leaking the shared file.
        console.error("GET /api/schedules: agent_schedules missing:", (err as Error).message)
        return NextResponse.json([])
      }
      throw err
    }
  }

  const schedules = await readSchedules()
  return NextResponse.json(schedules)
}

/**
 * POST /api/schedules
 *
 * Create a schedule in the caller's workspace. Same body validation and nextRunAt semantics as
 * before; the row is keyed by ctx.workspaceId so two workspaces can hold schedules independently.
 */
export async function POST(request: Request) {
  try {
    const ctx = await assistantContext()
    if (ctx && !ctx.isOwner) {
      return NextResponse.json(
        { error: "Use event listeners in Settings -> Automation on hosted workspaces." },
        { status: 403 },
      )
    }

    const body = (await request.json()) as Partial<AgentSchedule>

    if (!body.name || !body.agent || !body.prompt) {
      return NextResponse.json(
        { error: "name, agent, and prompt are required" },
        { status: 400 },
      )
    }

    const schedule: AgentSchedule = {
      id: randomUUID(),
      name: body.name,
      agent: body.agent,
      prompt: body.prompt,
      frequency: body.frequency ?? "daily",
      hour: body.hour ?? 9,
      dayOfWeek: body.dayOfWeek,
      enabled: body.enabled ?? true,
      lastRunAt: null,
      nextRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: new Date().toISOString(),
    }

    schedule.nextRunAt = calculateNextRun(schedule).toISOString()

    if (ctx && supabaseConfigured()) {
      await insertSchedule(adminClient(), ctx.workspaceId, schedule)
      return NextResponse.json(schedule, { status: 201 })
    }

    const schedules = await readSchedules()
    schedules.push(schedule)
    await writeSchedules(schedules)

    return NextResponse.json(schedule, { status: 201 })
  } catch {
    return NextResponse.json({ error: "Failed to create schedule" }, { status: 500 })
  }
}
