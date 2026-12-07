import { NextResponse } from "next/server"
import { execFile } from "child_process"
import { promisify } from "util"
import { BIN, GOG_ACCOUNT } from "@/lib/config"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { listGoogleCalendarEvents, resolveWorkspaceGoogleAccessToken } from "@/lib/google-connect-server"
import { normalizeCalendarEvents, type CalendarEvent } from "@/lib/calendar-feed"

const execFileAsync = promisify(execFile)
const GOG = BIN.gog

export type { CalendarEvent }

/**
 * GET /api/calendar — the workspace's upcoming events.
 *
 * Cloud first: the workspace's Google connection (works on Vercel). The local gog CLI remains a
 * fallback for self-hosted dev. Never fails the surface: any error degrades to an empty list.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ events: [] })

  try {
    const auth = await resolveWorkspaceGoogleAccessToken(adminClient(), { workspaceId: ctx.workspaceId })
    if (auth) {
      const rows = await listGoogleCalendarEvents(auth.accessToken, { daysAhead: 30, maxResults: 20 })
      const events = normalizeCalendarEvents(rows, 50)
      if (events.length > 0) return NextResponse.json({ events })
    }
  } catch {
    // Fall through to the local CLI path.
  }

  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    return NextResponse.json({ events: [] })
  }

  const now = new Date().toISOString()
  const in30days = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()

  const attempts = [
    [GOG, ["calendar", "events", "primary", "--from", now, "--to", in30days, "--json"]],
    [GOG, ["calendar", "events", GOG_ACCOUNT, "--from", now, "--to", in30days, "--json"]],
  ] as const

  for (const [cmd, args] of attempts) {
    try {
      const { stdout } = await execFileAsync(cmd, [...args], { timeout: 10000 })
      if (!stdout.trim()) continue
      const events = normalizeCalendarEvents(JSON.parse(stdout), 50)
      if (events.length > 0 || stdout.trim() === "[]") {
        return NextResponse.json({ events })
      }
    } catch {
      continue
    }
  }

  return NextResponse.json({ events: [] })
}
