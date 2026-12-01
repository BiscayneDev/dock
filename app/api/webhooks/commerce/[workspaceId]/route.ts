import { NextRequest, NextResponse } from "next/server"
import { isUuid } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  parseCommerceWebhookInflow,
  verifyCommerceWebhookSignature,
} from "@/lib/commerce-rail"
import {
  loadActiveCommerceRow,
  recordSettledUsdcRevenue,
  unsealWorkspaceWebhookSecret,
} from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

interface RouteContext {
  params: Promise<{ workspaceId: string }>
}

/**
 * POST /api/webhooks/commerce/[workspaceId] — HMAC-SHA256 verified MoonPay Commerce
 * webhook endpoint. Records settled USDC inflows into `public.workspace_revenue_events`
 * with idempotent deduplication on `(workspace_id, source, external_event_id)`.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { workspaceId } = await context.params
  if (!isUuid(workspaceId)) {
    return NextResponse.json({ error: "Invalid workspace identifier" }, { status: 404 })
  }

  const rawBody = await request.text()
  if (!rawBody || rawBody.length > 256_000) {
    return NextResponse.json({ error: "Empty or oversized payload" }, { status: 400 })
  }

  const admin = adminClient()
  const conn = await loadActiveCommerceRow(admin, workspaceId)
  if (!conn) {
    return NextResponse.json({ error: "Commerce webhook not configured" }, { status: 404 })
  }

  const secret = await unsealWorkspaceWebhookSecret(admin, workspaceId)
  const sigCheck = verifyCommerceWebhookSignature({
    secret,
    rawBody,
    moonpayHeader:
      request.headers.get("moonpay-signature-v2") ?? request.headers.get("Moonpay-Signature-V2"),
    signatureHeader: request.headers.get("x-commerce-signature"),
    timestampHeader: request.headers.get("x-commerce-timestamp"),
  })

  if (!sigCheck.ok) {
    return NextResponse.json({ error: `Webhook signature rejected (${sigCheck.reason})` }, { status: 401 })
  }

  let jsonPayload: unknown
  try {
    jsonPayload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: "Malformed JSON body" }, { status: 400 })
  }

  const parsed = parseCommerceWebhookInflow(jsonPayload)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 })
  }

  if (!parsed.data.settled) {
    return NextResponse.json({ ok: true, ignored: "non_terminal_status" })
  }

  const projectId = parsed.data.projectId && isUuid(parsed.data.projectId) ? parsed.data.projectId : null

  const recorded = await recordSettledUsdcRevenue(admin, {
    workspaceId: conn.workspace_id,
    ownerId: conn.owner_id,
    projectId,
    source: "moonpay_commerce",
    network: parsed.data.network,
    amountMicroUsdc: parsed.data.amountMicroUsdc,
    externalEventId: parsed.data.externalEventId,
    payerAddress: parsed.data.payerAddress,
    txSignature: parsed.data.txSignature,
    memo: parsed.data.memo,
  })

  return NextResponse.json({
    ok: true,
    recorded: recorded.inserted,
    deduplicated: !recorded.inserted,
  })
}
