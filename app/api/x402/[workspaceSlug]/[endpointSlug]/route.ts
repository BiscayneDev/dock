import { NextRequest, NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import {
  buildX402Challenge,
  verifyOnChainUsdcSettlement,
  verifyX402PaymentEnvelope,
} from "@/lib/commerce-rail"
import {
  loadActiveCommerceBySlug,
  publicDockOrigin,
  recordSettledUsdcRevenue,
} from "@/lib/commerce-rail-server"

export const dynamic = "force-dynamic"

interface RouteContext {
  params: Promise<{ workspaceSlug: string; endpointSlug: string }>
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT, PAYMENT-SIGNATURE",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE",
  "Cache-Control": "no-store",
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}

async function handleX402SellerRequest(request: NextRequest, context: RouteContext) {
  const { workspaceSlug, endpointSlug } = await context.params
  const wsSlug = workspaceSlug.trim().toLowerCase()
  const epSlug = endpointSlug.trim().toLowerCase()

  const admin = adminClient()
  const conn = await loadActiveCommerceBySlug(admin, wsSlug)
  if (!conn || (!conn.solana_usdc_address && !conn.base_usdc_address)) {
    return NextResponse.json(
      { error: "Seller workspace not found or receiving wallet unconfigured" },
      { status: 404, headers: CORS_HEADERS },
    )
  }

  const { data: epRow, error } = await admin
    .from("x402_product_endpoints")
    .select(
      "id, workspace_id, owner_id, project_id, slug, title, description, price_micro_usdc, networks, payload_kind, response_payload, status",
    )
    .eq("workspace_id", conn.workspace_id)
    .eq("slug", epSlug)
    .maybeSingle()

  if (error || !epRow || (epRow as { status?: string }).status !== "active") {
    return NextResponse.json(
      { error: "x402 product endpoint not found or paused" },
      { status: 404, headers: CORS_HEADERS },
    )
  }

  const endpoint = epRow as {
    id: string
    workspace_id: string
    owner_id: string
    project_id: string | null
    slug: string
    title: string
    description: string
    price_micro_usdc: number
    networks: string[] | null
    payload_kind: "json" | "markdown"
    response_payload: string
  }

  const resourceUrl = `${publicDockOrigin()}/api/x402/${wsSlug}/${epSlug}`
  const paymentHeader =
    request.headers.get("x-payment") ??
    request.headers.get("payment-signature") ??
    null

  const challenge = buildX402Challenge({
    resourceUrl,
    title: endpoint.title,
    priceMicroUsdc: Number(endpoint.price_micro_usdc),
    solanaAddress: conn.solana_usdc_address,
    baseAddress: conn.base_usdc_address,
    networks: endpoint.networks,
  })

  if (!paymentHeader) {
    return NextResponse.json(challenge.body, {
      status: 402,
      headers: {
        ...CORS_HEADERS,
        "PAYMENT-REQUIRED": challenge.paymentRequiredHeader,
      },
    })
  }

  const verified = verifyX402PaymentEnvelope({
    headerValue: paymentHeader,
    expectedSolanaAddress: conn.solana_usdc_address,
    expectedBaseAddress: conn.base_usdc_address,
    minAmountMicroUsdc: Number(endpoint.price_micro_usdc),
  })

  if (!verified.ok) {
    return NextResponse.json(
      {
        ...challenge.body,
        error: `Invalid X-PAYMENT proof: ${verified.error}`,
      },
      {
        status: 402,
        headers: {
          ...CORS_HEADERS,
          "PAYMENT-REQUIRED": challenge.paymentRequiredHeader,
        },
      },
    )
  }

  if (
    process.env.X402_VERIFY_ONCHAIN === "1" ||
    request.headers.get("x-verify-onchain") === "1"
  ) {
    const onChain = await verifyOnChainUsdcSettlement({
      network: verified.payment.network,
      txSignature: verified.payment.txSignature,
      expectedPayTo: verified.payment.payTo,
      minAmountMicroUsdc: Number(endpoint.price_micro_usdc),
      solanaRpcUrl: process.env.SOLANA_RPC_URL,
      baseRpcUrl: process.env.BASE_RPC_URL,
    })
    if (!onChain.ok) {
      return NextResponse.json(
        {
          ...challenge.body,
          error: `On-chain USDC verification failed: ${onChain.error}`,
        },
        {
          status: 402,
          headers: {
            ...CORS_HEADERS,
            "PAYMENT-REQUIRED": challenge.paymentRequiredHeader,
          },
        },
      )
    }
  }

  // Replay-safe settlement: `tx:<network>:<txSignature>` is unique per workspace
  const settled = await recordSettledUsdcRevenue(admin, {
    workspaceId: endpoint.workspace_id,
    ownerId: endpoint.owner_id,
    projectId: endpoint.project_id,
    endpointId: endpoint.id,
    source: "x402",
    network: verified.payment.network,
    amountMicroUsdc: verified.payment.amountMicroUsdc,
    externalEventId: `tx:${verified.payment.network}:${verified.payment.txSignature}`,
    payerAddress: verified.payment.payerAddress,
    txSignature: verified.payment.txSignature,
    memo: `x402:/${endpoint.slug}`,
  })

  if (!settled.inserted) {
    return NextResponse.json(
      {
        ...challenge.body,
        error: "payment_already_consumed",
      },
      {
        status: 402,
        headers: {
          ...CORS_HEADERS,
          "PAYMENT-REQUIRED": challenge.paymentRequiredHeader,
        },
      },
    )
  }

  const receiptHeader = Buffer.from(
    JSON.stringify({
      settled: true,
      network: verified.payment.network,
      txSignature: verified.payment.txSignature,
      amountMicroUsdc: verified.payment.amountMicroUsdc,
    }),
    "utf8",
  ).toString("base64")

  if (endpoint.payload_kind === "markdown") {
    return new NextResponse(endpoint.response_payload, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "text/markdown; charset=utf-8",
        "X-PAYMENT-RESPONSE": receiptHeader,
      },
    })
  }

  let parsedPayload: unknown = endpoint.response_payload
  try {
    parsedPayload = JSON.parse(endpoint.response_payload)
  } catch {
    parsedPayload = { data: endpoint.response_payload }
  }

  return NextResponse.json(parsedPayload, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "X-PAYMENT-RESPONSE": receiptHeader,
    },
  })
}

export async function GET(request: NextRequest, context: RouteContext) {
  return handleX402SellerRequest(request, context)
}

export async function POST(request: NextRequest, context: RouteContext) {
  return handleX402SellerRequest(request, context)
}
