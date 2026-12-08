import { timingSafeEqual } from "crypto"
import { NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { ingestEmailToKnowledge } from "@/lib/email-ingest-server"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Daily Gmail → Knowledge sweep. Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET`.
// Every workspace with a Google connection gets its recent mail ingested (deduped by doc id), so
// the swarm's knowledge base tracks the company's inbox without anyone clicking a button.
// Fails closed when CRON_SECRET is unset.

const DEFAULT_QUERY = "in:inbox newer_than:1d"
const MAX_WORKSPACES = 20
const WORK_BUDGET_MS = 240_000

function authorized(request: Request): boolean | "unconfigured" {
  const secret = process.env.CRON_SECRET
  if (!secret) return "unconfigured"
  const header = request.headers.get("authorization") ?? ""
  const expected = `Bearer ${secret}`
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

interface ConnectionRow {
  workspace_id: string | null
  owner_id: string | null
}

async function tick(request: Request) {
  const auth = authorized(request)
  if (auth === "unconfigured") return NextResponse.json({ error: "Cron not configured" }, { status: 503 })
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const admin = adminClient()
  const started = Date.now()
  const url = new URL(request.url)
  const query = url.searchParams.get("q")?.trim() || DEFAULT_QUERY

  const { data, error } = await admin
    .from("workspace_google_connections")
    .select("workspace_id, owner_id")
    .order("created_at", { ascending: true })
    .limit(MAX_WORKSPACES)
  if (error) {
    return NextResponse.json({ error: `connections: ${error.message}` }, { status: 500 })
  }

  const connections = ((data ?? []) as ConnectionRow[]).filter(
    (row): row is { workspace_id: string; owner_id: string } =>
      typeof row.workspace_id === "string" && typeof row.owner_id === "string",
  )

  const results: Array<{
    workspaceId: string
    ok: boolean
    ingested: number
    skipped: number
    reason?: string
    error?: string
  }> = []

  for (const connection of connections) {
    if (Date.now() > started + WORK_BUDGET_MS) break
    const result = await ingestEmailToKnowledge({
      admin,
      workspaceId: connection.workspace_id,
      ownerId: connection.owner_id,
      query,
      max: 10,
    })
    results.push({
      workspaceId: connection.workspace_id,
      ok: result.ok,
      ingested: result.ingested.length,
      skipped: result.skipped.length,
      ...(result.ok ? {} : { reason: result.reason, error: result.error }),
    })
  }

  const ingested = results.reduce((sum, result) => sum + result.ingested, 0)
  return NextResponse.json({
    ok: true,
    workspaces: connections.length,
    ingested,
    elapsedMs: Date.now() - started,
    results,
  })
}

export async function GET(request: Request) {
  return tick(request)
}

export async function POST(request: Request) {
  return tick(request)
}
