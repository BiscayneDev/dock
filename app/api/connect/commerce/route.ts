import { NextRequest, NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  disconnectCommerceConnection,
  getCommerceConnectionView,
  loadActiveCommerceRow,
  upsertCommerceConnection,
} from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const view = await getCommerceConnectionView(adminClient(), ctx.workspaceId)
  return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } })
}

export async function POST(request: NextRequest) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body")
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Malformed JSON body" }, { status: 400 })
  }

  const admin = adminClient()
  const existing = await loadActiveCommerceRow(admin, ctx.workspaceId)

  const nextSol =
    body.solanaUsdcAddress !== undefined
      ? typeof body.solanaUsdcAddress === "string"
        ? body.solanaUsdcAddress.trim() || null
        : null
      : existing?.solana_usdc_address ?? null
  const nextBase =
    body.baseUsdcAddress !== undefined
      ? typeof body.baseUsdcAddress === "string"
        ? body.baseUsdcAddress.trim() || null
        : null
      : existing?.base_usdc_address ?? null

  // Standing security rule: changing an already-configured payout address requires explicit confirmation.
  const solChanged =
    Boolean(existing?.solana_usdc_address) && nextSol !== existing?.solana_usdc_address
  const baseChanged =
    Boolean(existing?.base_usdc_address) && nextBase !== existing?.base_usdc_address
  if ((solChanged || baseChanged) && body.confirmPayoutChange !== true) {
    return NextResponse.json(
      {
        error: "Changing an existing USDC payout address requires explicit confirmation.",
        requiresConfirmation: true,
      },
      { status: 409 },
    )
  }

  const result = await upsertCommerceConnection(admin, {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.userId,
    workspaceSlug: typeof body.workspaceSlug === "string" ? body.workspaceSlug : undefined,
    solanaUsdcAddress: body.solanaUsdcAddress !== undefined ? nextSol : undefined,
    baseUsdcAddress: body.baseUsdcAddress !== undefined ? nextBase : undefined,
    commerceApiKey: typeof body.commerceApiKey === "string" ? body.commerceApiKey : undefined,
    commerceWebhookSecret:
      typeof body.commerceWebhookSecret === "string" ? body.commerceWebhookSecret : undefined,
    commerceCheckoutBaseUrl:
      typeof body.commerceCheckoutBaseUrl === "string" ? body.commerceCheckoutBaseUrl : undefined,
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 })
  }

  return NextResponse.json(result.view)
}

export async function DELETE() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const ok = await disconnectCommerceConnection(adminClient(), ctx.workspaceId)
  if (!ok) {
    return NextResponse.json({ error: "Could not disconnect commerce rail" }, { status: 500 })
  }
  return NextResponse.json({ disconnected: true })
}
