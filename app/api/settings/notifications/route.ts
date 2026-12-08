import { NextResponse } from "next/server"
import { readFile, writeFile, mkdir } from "fs/promises"
import { join } from "path"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"

const SETTINGS_PATH = join(process.cwd(), "data", "settings.json")

export interface NotificationSettings {
  taskActivationAlerts: boolean
  agentCompletionToasts: boolean
  scoutSignalAlerts: boolean
  dealFlowDigest: boolean
  baronDailyReport: boolean
}

const DEFAULTS: NotificationSettings = {
  taskActivationAlerts: true,
  agentCompletionToasts: true,
  scoutSignalAlerts: true,
  dealFlowDigest: false,
  baronDailyReport: false,
}

function supabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
}

/**
 * Workspace notification settings. Supabase (0029) is the store; data/settings.json is only a
 * local-dev fallback when Supabase is not configured.
 */
async function readSettings(): Promise<NotificationSettings> {
  if (supabaseConfigured()) {
    try {
      const ctx = await assistantContext()
      if (ctx) {
        const { data, error } = await adminClient()
          .from("notification_settings")
          .select("data")
          .eq("workspace_id", ctx.workspaceId)
          .maybeSingle()
        if (!error && data?.data) {
          return { ...DEFAULTS, ...(data.data as Partial<NotificationSettings>) }
        }
      }
    } catch {
      // Fall through to the file path.
    }
  }
  try {
    const raw = await readFile(SETTINGS_PATH, "utf-8")
    const parsed = JSON.parse(raw) as { notifications?: NotificationSettings }
    return { ...DEFAULTS, ...(parsed.notifications ?? {}) }
  } catch {
    return DEFAULTS
  }
}

async function writeSettings(notifications: NotificationSettings): Promise<void> {
  if (supabaseConfigured()) {
    const ctx = await assistantContext()
    if (ctx) {
      const { error } = await adminClient()
        .from("notification_settings")
        .upsert(
          { workspace_id: ctx.workspaceId, data: notifications, updated_at: new Date().toISOString() },
          { onConflict: "workspace_id" },
        )
      if (!error) return
      throw new Error(`notification_settings: ${error.message}`)
    }
  }
  let existing: Record<string, unknown> = {}
  try {
    const raw = await readFile(SETTINGS_PATH, "utf-8")
    existing = JSON.parse(raw) as Record<string, unknown>
  } catch {
    // First write
  }
  const updated = { ...existing, notifications }
  await mkdir(join(process.cwd(), "data"), { recursive: true })
  await writeFile(SETTINGS_PATH, JSON.stringify(updated, null, 2), "utf-8")
}

export async function GET() {
  const settings = await readSettings()
  return NextResponse.json(settings)
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<NotificationSettings>
    const current = await readSettings()
    const updated: NotificationSettings = { ...current, ...body }
    await writeSettings(updated)
    return NextResponse.json(updated)
  } catch {
    return NextResponse.json({ error: "Failed to save settings" }, { status: 400 })
  }
}
