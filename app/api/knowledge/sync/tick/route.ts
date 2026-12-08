import { timingSafeEqual } from "crypto"
import { NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { syncWorkspaceKnowledge } from "@/lib/knowledge-sync-server"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Daily knowledge reconciliation. Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET`.
// Strategy is synced for every workspace; code for those with a GitHub connection. Idempotent:
// each run rewrites the same document ids (strategy/current, repo/overview, repo/pr-<n>).

const MAX_WORKSPACES = 25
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

async function tick(request: Request) {
  const auth = authorized(request)
  if (auth === "unconfigured") return NextResponse.json({ error: "Cron not configured" }, { status: 503 })
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const admin = adminClient()
  const started = Date.now()
  const { data, error } = await admin
    .from("workspaces")
    .select("id, owner_id")
    .order("created_at", { ascending: true })
    .limit(MAX_WORKSPACES)
  if (error) return NextResponse.json({ error: `workspaces: ${error.message}` }, { status: 500 })

  const workspaces = ((data ?? []) as Array<{ id?: string; owner_id?: string }>).filter(
    (row): row is { id: string; owner_id: string } =>
      typeof row.id === "string" && typeof row.owner_id === "string",
  )

  const results: Array<{ workspaceId: string; ok: boolean; strategy: boolean; prs: number; errors: string[] }> = []
  for (const workspace of workspaces) {
    if (Date.now() > started + WORK_BUDGET_MS) break
    const result = await syncWorkspaceKnowledge({
      admin,
      workspaceId: workspace.id,
      ownerId: workspace.owner_id,
      target: "all",
      sinceDays: 1,
    })
    results.push({
      workspaceId: workspace.id,
      ok: result.ok,
      strategy: Boolean(result.strategy),
      prs: result.code?.pullRequests ?? 0,
      errors: result.errors,
    })
  }

  return NextResponse.json({
    ok: true,
    workspaces: workspaces.length,
    synced: results.length,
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
