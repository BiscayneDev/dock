import { NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { microToUsdc } from "@/lib/commerce-rail"
import { publicDockOrigin } from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

/**
 * GET /api/x402/directory — public Buoy-compatible catalog feed of active,
 * owner-approved (`buoy_listed = true`) x402 USDC seller endpoints across Dock ventures.
 * Zero owner emails, zero secrets, zero PII.
 */
export async function GET() {
  const admin = adminClient()
  const origin = publicDockOrigin()

  const { data: epRows, error } = await admin
    .from("x402_product_endpoints")
    .select(
      "workspace_id, slug, title, description, price_micro_usdc, networks, payload_kind, call_count, updated_at",
    )
    .eq("status", "active")
    .eq("buoy_listed", true)
    .order("call_count", { ascending: false })
    .limit(100)

  if (error || !Array.isArray(epRows) || epRows.length === 0) {
    return NextResponse.json({ listings: [] }, { headers: { "Cache-Control": "public, max-age=30" } })
  }

  const wsIds = Array.from(new Set(epRows.map((r) => String((r as { workspace_id?: unknown }).workspace_id ?? "")).filter(Boolean)))
  const { data: connRows } = await admin
    .from("workspace_commerce_connections")
    .select("workspace_id, workspace_slug, solana_usdc_address, base_usdc_address")
    .in("workspace_id", wsIds)
    .is("revoked_at", null)

  const slugByWs = new Map<string, string>()
  for (const c of (connRows ?? []) as Array<Record<string, unknown>>) {
    if (c.solana_usdc_address || c.base_usdc_address) {
      slugByWs.set(String(c.workspace_id), String(c.workspace_slug))
    }
  }

  const listings = (epRows as Array<Record<string, unknown>>)
    .map((r) => {
      const wsSlug = slugByWs.get(String(r.workspace_id ?? ""))
      if (!wsSlug) return null
      const slug = String(r.slug ?? "")
      const priceMicro = Number(r.price_micro_usdc ?? 0)
      return {
        sellerSlug: wsSlug,
        endpointSlug: slug,
        title: String(r.title ?? ""),
        description: String(r.description ?? ""),
        priceUsdc: microToUsdc(priceMicro),
        asset: "USDC",
        networks: Array.isArray(r.networks) ? r.networks : ["solana", "base"],
        payloadKind: r.payload_kind === "markdown" ? "markdown" : "json",
        endpointUrl: `${origin}/api/x402/${wsSlug}/${slug}`,
        settledCalls: Number(r.call_count ?? 0),
        updatedAt: String(r.updated_at ?? ""),
      }
    })
    .filter(Boolean)

  return NextResponse.json(
    { listings },
    {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=30",
      },
    },
  )
}
