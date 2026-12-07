import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { monthStartIso } from "@/lib/briefs"
import { adminClient } from "@/lib/tenancy"
import {
  getCommerceConnectionView,
  loadWorkspaceVenturePnl,
} from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

function safeNonNegativeInt(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.round(n)
}

/**
 * GET /api/pnl — Workspace Venture P&L (7-day & all-time Earned USDC vs. Agent Spend),
 * active hosted x402 seller endpoints, recent settled USDC inflows, Commerce status,
 * plus workspace-wide monthly spend/cap telemetry and pending Inbox decision count.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const admin = adminClient()
  const periodStart = monthStartIso(new Date())

  const [bundle, commerce, projectRowsRes, ledgerRowsRes, briefRowsRes, pendingDecisionsRes] = await Promise.all([
    loadWorkspaceVenturePnl(admin, ctx.workspaceId),
    getCommerceConnectionView(admin, ctx.workspaceId),
    admin
      .from("projects")
      .select("monthly_spend_cap_cents")
      .eq("workspace_id", ctx.workspaceId),
    admin
      .from("ledger_entries")
      .select("cost_cents")
      .eq("workspace_id", ctx.workspaceId)
      .in("kind", ["run_succeeded", "run_failed"])
      .gte("created_at", periodStart),
    admin
      .from("project_briefs")
      .select("budget_cents")
      .eq("workspace_id", ctx.workspaceId)
      .in("state", ["approved", "running"]),
    admin
      .from("decisions")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ctx.workspaceId)
      .eq("status", "pending"),
  ])

  const projectRows = ((projectRowsRes.data ?? []) as unknown as Array<Record<string, unknown>>)
  let cappedCount = 0
  let capSumCents = 0
  for (const p of projectRows) {
    const rawCap = p.monthly_spend_cap_cents
    if (typeof rawCap === "number" && Number.isFinite(rawCap) && rawCap >= 0) {
      cappedCount += 1
      capSumCents += Math.round(rawCap)
    }
  }
  const monthCapCents: number | null = cappedCount > 0 ? capSumCents : null

  const ledgerRows = ((ledgerRowsRes.data ?? []) as unknown as Array<Record<string, unknown>>)
  const monthSpentCents = ledgerRows.reduce((sum, r) => sum + safeNonNegativeInt(r.cost_cents), 0)

  const briefRows = ((briefRowsRes.data ?? []) as unknown as Array<Record<string, unknown>>)
  const monthReservedCents = briefRows.reduce((sum, r) => sum + safeNonNegativeInt(r.budget_cents), 0)

  const pendingDecisionsCount = safeNonNegativeInt(pendingDecisionsRes.count ?? 0)

  return NextResponse.json(
    {
      ...bundle,
      commerce,
      spendCap: {
        monthSpentCents,
        monthReservedCents,
        monthCapCents,
      },
      pendingDecisionsCount,
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
