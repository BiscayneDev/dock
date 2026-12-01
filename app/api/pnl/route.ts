import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  getCommerceConnectionView,
  loadWorkspaceVenturePnl,
} from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

/**
 * GET /api/pnl — Workspace Venture P&L (7-day & all-time Earned USDC vs. Agent Spend),
 * active hosted x402 seller endpoints, recent settled USDC inflows, and Commerce status.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const admin = adminClient()
  const [bundle, commerce] = await Promise.all([
    loadWorkspaceVenturePnl(admin, ctx.workspaceId),
    getCommerceConnectionView(admin, ctx.workspaceId),
  ])

  return NextResponse.json(
    {
      ...bundle,
      commerce,
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
