import test from "node:test"
import assert from "node:assert/strict"
import {
  decodeX402Challenge,
  evaluateBuoyCallBudget,
  filterAndRankBuoyCatalog,
  normalizeBuoySlug,
  parseEndpointPriceUsdc,
  resolveBuoyTargetUrl,
} from "../lib/buoy-tools-pure.ts"
import { summarizeToolCallLabel } from "../lib/worker-tools-pure.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"

const SAMPLE_REGISTRY = [
  {
    slug: "nansen-ai-nansen-api",
    name: "Nansen API",
    description: "Smart money and on-chain wallet analytics over x402 USDC",
    base_url: "https://api.nansen.ai",
    capabilities: ["x402", "usdc", "analytics"],
    cost: { model: "usage_based", per_call: 0.01, currency: "USD", free_tier_calls: null },
    endpoints_count: 30,
  },
  {
    slug: "agentmail-email",
    name: "AgentMail",
    description: "Programmatic agent email inboxes settled per call via x402",
    base_url: "https://x402.api.agentmail.to",
    capabilities: ["x402", "email"],
    cost: { model: "usage_based", per_call: 0.005, currency: "USD", free_tier_calls: 3 },
    endpoints_count: 8,
  },
  {
    slug: "buoy-onramp",
    name: "Buoy x402 Onramp",
    description: "Wrap any REST API into a paid x402 endpoint",
    base_url: "https://openshipyard.xyz/x/buoy-onramp",
    capabilities: ["x402", "proxy"],
    cost: { model: "usage_based", per_call: 0.01, currency: "USD", free_tier_calls: 3 },
    endpoints_count: 1,
  },
]

test("filterAndRankBuoyCatalog ranks relevant x402 APIs and falls back cleanly on empty query", () => {
  const walletHits = filterAndRankBuoyCatalog(SAMPLE_REGISTRY, "nansen wallet analytics", 3)
  assert.equal(walletHits[0].slug, "nansen-ai-nansen-api")
  assert.equal(walletHits[0].endpointsCount, 30)

  const allHits = filterAndRankBuoyCatalog(SAMPLE_REGISTRY, "", 2)
  assert.equal(allHits.length, 2)
})

test("parseEndpointPriceUsdc extracts probed USDC/call rates and falls back to listing default", () => {
  assert.equal(
    parseEndpointPriceUsdc(
      "Probed live 2026-10-03 · 7.5 USDC/call · x402 v2 · eip155:8453",
      0.01,
    ),
    7.5,
  )
  assert.equal(parseEndpointPriceUsdc("Standard endpoint", 0.02), 0.02)
})

test("evaluateBuoyCallBudget enforces specialist brief budget ceiling in cents", () => {
  const blocked = evaluateBuoyCallBudget({ priceUsdc: 2.0, remainingBudgetCents: 25 })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.priceCents, 200)
  assert.match(blocked.reason ?? "", /exceeds this specialist's remaining budget/)

  const ok = evaluateBuoyCallBudget({ priceUsdc: 0.05, remainingBudgetCents: 25 })
  assert.deepEqual(ok, { allowed: true, priceCents: 5 })
})

test("resolveBuoyTargetUrl routes proxy_enabled listings via /x/[slug] and blocks path traversal", () => {
  const proxied = resolveBuoyTargetUrl({
    catalogOrigin: "https://openshipyard.xyz",
    slug: "buoy-onramp",
    baseUrl: "https://internal.example.com",
    proxyEnabled: true,
    path: "/v1/buoy/onramp",
    queryParams: { dryRun: true },
  })
  assert.deepEqual(proxied, {
    ok: true,
    url: "https://openshipyard.xyz/x/buoy-onramp/v1/buoy/onramp?dryRun=true",
    viaProxy: true,
  })

  assert.equal(normalizeBuoySlug("../evil"), null)
  const traversal = resolveBuoyTargetUrl({
    slug: "nansen-ai-nansen-api",
    baseUrl: "https://api.nansen.ai",
    path: "/../../etc/passwd",
  })
  assert.deepEqual(traversal, { ok: false, error: "invalid_endpoint_path" })
})

test("decodeX402Challenge decodes both v2 payment-required headers and v1 JSON bodies", () => {
  const v2Payload = Buffer.from(
    JSON.stringify({
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          maxAmountRequired: "2000000",
          payTo: "0x93053f1e7A5eFEDa532Fe69CbbE43cBEc3A0F13f",
          asset: "USDC",
        },
      ],
    }),
  ).toString("base64")

  const decodedV2 = decodeX402Challenge({ paymentRequiredHeader: v2Payload })
  assert.deepEqual(decodedV2, {
    scheme: "exact",
    network: "eip155:8453",
    amountRaw: "2000000",
    amountUsdc: 2,
    payTo: "0x93053f1e7A5eFEDa532Fe69CbbE43cBEc3A0F13f",
    asset: "USDC",
    description: null,
  })

  const decodedV1 = decodeX402Challenge({
    bodyText: JSON.stringify({
      x402: {
        accepts: [
          {
            scheme: "x402-solana",
            network: "solana-mainnet",
            amount: "10000",
            recipient: "So11111111111111111111111111111111111111112",
          },
        ],
      },
    }),
  })
  assert.equal(decodedV1?.amountUsdc, 0.01)
  assert.equal(decodedV1?.network, "solana-mainnet")
})

test("buildWorkerTools exposes buoy_discover in all modes when buoyEnabled, and gates buoy_call to build mode + budget ceiling", async () => {
  const fakeAdmin = /** @type {any} */ ({})

  const planTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "u-1",
    runId: "r-plan",
    mode: "plan",
    buoyEnabled: true,
    buoyMaxSpendCents: 15,
  })
  assert.ok("buoy_discover" in planTools)
  assert.ok(!("buoy_call" in planTools))

  const mockFetch = async (input) => {
    const url = String(input)
    if (url === "https://openshipyard.xyz/api/v1/registry") {
      return new Response(
        JSON.stringify({ success: true, data: { count: 3, apis: SAMPLE_REGISTRY } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    if (url === "https://openshipyard.xyz/api/v1/listings/nansen-ai-nansen-api") {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            slug: "nansen-ai-nansen-api",
            name: "Nansen API",
            base_url: "https://api.nansen.ai",
            proxy_enabled: false,
            cost_per_call: 0.01,
            endpoints: [
              {
                method: "POST",
                path: "/api/v1/agent/expert",
                description: "Probed live · 7.5 USDC/call · x402 v2",
              },
              {
                method: "GET",
                path: "/api/v1/ping",
                description: "Probed live · 0.05 USDC/call · x402 v2",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    if (url === "https://api.nansen.ai/api/v1/ping") {
      return new Response(
        JSON.stringify({
          x402: {
            accepts: [{ scheme: "exact", network: "eip155:8453", maxAmountRequired: "50000", payTo: "0xabc" }],
          },
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      )
    }
    return new Response("not found", { status: 404 })
  }

  const buildTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "u-1",
    runId: "r-build",
    mode: "build",
    buoyEnabled: true,
    buoyMaxSpendCents: 20, // $0.20 ceiling
    fetchImpl: mockFetch,
  })

  const disc = await buildTools.buoy_discover.execute({ query: "nansen" }, /** @type {any} */ ({}))
  assert.equal(disc.ok, true)
  assert.equal(disc.apis[0].slug, "nansen-ai-nansen-api")

  // $7.50 endpoint must be blocked by $0.20 specialist ceiling BEFORE calling api.nansen.ai
  const overCap = await buildTools.buoy_call.execute(
    { slug: "nansen-ai-nansen-api", method: "POST", path: "/api/v1/agent/expert" },
    /** @type {any} */ ({}),
  )
  assert.equal(overCap.ok, false)
  assert.equal(overCap.status, "budget_exceeded")

  // $0.05 endpoint is within $0.20 ceiling and decodes live 402 x402 challenge
  const probe = await buildTools.buoy_call.execute(
    { slug: "nansen-ai-nansen-api", method: "GET", path: "/api/v1/ping" },
    /** @type {any} */ ({}),
  )
  assert.equal(probe.ok, true)
  assert.equal(probe.status, 402)
  assert.equal(probe.paymentRequired, true)
  assert.equal(probe.challenge.amountUsdc, 0.05)

  assert.equal(
    summarizeToolCallLabel("buoy_call", { slug: "nansen-ai-nansen-api", method: "GET", path: "/api/v1/ping" }),
    "Calling Buoy x402 (nansen-ai-nansen-api): GET /api/v1/ping",
  )
})
