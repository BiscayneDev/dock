import test from "node:test"
import assert from "node:assert/strict"
import {
  BASE_MAINNET_CAIP2,
  BASE_USDC_CONTRACT,
  SOLANA_MAINNET_CAIP2,
  SOLANA_USDC_MINT,
  buildMoonPayCommercePaylink,
  buildX402Challenge,
  computeCommerceProposalHash,
  computeVenturePnl,
  deriveCommerceSealKey,
  normalizeConnectorRejectionFeedback,
  parseCommerceWebhookInflow,
  sealCommerceSecret,
  signCommerceWebhookPayload,
  unsealCommerceSecret,
  validateX402EndpointProposal,
  verifyCommerceWebhookSignature,
  verifyOnChainUsdcSettlement,
  verifyX402PaymentEnvelope,
} from "../lib/commerce-rail.ts"

const SOL_ADDR = "2WbJwRGg4EtGWPon6J4E6cZA3GefYDKmgYwH8Cv3ej9z"
const BASE_ADDR = "0x742d35Cc6634C0532925a3b844Bc454e4438f44e"

test("sealCommerceSecret binds workspaceId via AES-256-GCM AAD so cross-workspace unseal fails", () => {
  const key = deriveCommerceSealKey({ COMMERCE_CONNECT_ENC_KEY: "test-commerce-secret-key-32-chars!" })
  const ct = sealCommerceSecret("mp_live_secret_value", key, "ws-alpha-001")
  assert.equal(unsealCommerceSecret(ct, key, "ws-alpha-001"), "mp_live_secret_value")
  assert.throws(() => unsealCommerceSecret(ct, key, "ws-beta-002"))
})

test("buildMoonPayCommercePaylink enforces Solana USDC first, Base USDC second, and formats checkout URL", () => {
  const both = buildMoonPayCommercePaylink({
    workspaceId: "ws-1",
    workspaceSlug: "acme-ai",
    title: "Weekly Competitor Brief",
    priceUsdc: 29,
    solanaAddress: SOL_ADDR,
    baseAddress: BASE_ADDR,
  })
  assert.equal(both.preferredNetwork, "solana")
  assert.equal(both.currencyCode, "usdc_sol")
  assert.equal(both.receivingAddress, SOL_ADDR)
  assert.ok(both.checkoutUrl.includes("currencyCode=usdc_sol"))
  assert.ok(both.checkoutUrl.includes(encodeURIComponent(SOL_ADDR)))

  const baseOnly = buildMoonPayCommercePaylink({
    workspaceId: "ws-1",
    workspaceSlug: "acme-ai",
    title: "Audit API",
    priceUsdc: 15,
    baseAddress: BASE_ADDR,
  })
  assert.equal(baseOnly.preferredNetwork, "base")
  assert.equal(baseOnly.currencyCode, "usdc_base")
})

test("verifyCommerceWebhookSignature and parseCommerceWebhookInflow validate HMAC, replay window, and USDC settlement", () => {
  const secret = "whsec_moonpay_test_secret_12345"
  const nowSec = 1_800_000_000
  const bodyObj = {
    type: "payment.completed",
    data: {
      id: "chg_987654321",
      status: "completed",
      currencyCode: "usdc_sol",
      quoteCurrencyAmount: 49.5,
      cryptoTransactionId: "5KtPn1LGuxhFLi92837465918273645abc",
      metadata: { memo: "Pro tier subscription" },
    },
  }
  const rawBody = JSON.stringify(bodyObj)
  const sig = signCommerceWebhookPayload(secret, nowSec, rawBody)

  const okCheck = verifyCommerceWebhookSignature({
    secret,
    rawBody,
    moonpayHeader: `t=${nowSec},s=${sig}`,
    nowSeconds: nowSec + 30,
  })
  assert.deepEqual(okCheck, { ok: true })

  // Stale replay (>300s) rejected
  const stale = verifyCommerceWebhookSignature({
    secret,
    rawBody,
    moonpayHeader: `t=${nowSec},s=${sig}`,
    nowSeconds: nowSec + 900,
  })
  assert.equal(stale.ok, false)

  // Tampered body rejected
  const tampered = verifyCommerceWebhookSignature({
    secret,
    rawBody: rawBody.replace("49.5", "4950"),
    moonpayHeader: `t=${nowSec},s=${sig}`,
    nowSeconds: nowSec,
  })
  assert.equal(tampered.ok, false)

  const parsed = parseCommerceWebhookInflow(bodyObj)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.data.settled, true)
    assert.equal(parsed.data.network, "solana")
    assert.equal(parsed.data.amountMicroUsdc, 49_500_000)
    assert.equal(parsed.data.externalEventId, "chg_987654321")
  }
})

test("buildX402Challenge emits Solana USDC first, Base USDC second, and verifyX402PaymentEnvelope enforces recipient + price floor", () => {
  const challenge = buildX402Challenge({
    resourceUrl: "https://dock-harness.vercel.app/api/x402/acme-ai/lead-enrich",
    title: "Lead Enrichment Endpoint",
    priceMicroUsdc: 25_000, // $0.025 USDC
    solanaAddress: SOL_ADDR,
    baseAddress: BASE_ADDR,
  })

  assert.equal(challenge.body.accepts.length, 2)
  assert.equal(challenge.body.accepts[0].network, SOLANA_MAINNET_CAIP2)
  assert.equal(challenge.body.accepts[0].asset, SOLANA_USDC_MINT)
  assert.equal(challenge.body.accepts[0].payTo, SOL_ADDR)
  assert.equal(challenge.body.accepts[1].network, BASE_MAINNET_CAIP2)
  assert.equal(challenge.body.accepts[1].asset, BASE_USDC_CONTRACT)
  assert.equal(challenge.body.accepts[1].payTo, BASE_ADDR)

  // Valid Solana USDC payment header
  const validHeader = Buffer.from(
    JSON.stringify({
      x402Version: 1,
      scheme: "exact",
      network: SOLANA_MAINNET_CAIP2,
      payload: {
        payTo: SOL_ADDR,
        from: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
        amount: "25000",
        txSignature: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM",
      },
    }),
    "utf8",
  ).toString("base64")

  const verified = verifyX402PaymentEnvelope({
    headerValue: validHeader,
    expectedSolanaAddress: SOL_ADDR,
    expectedBaseAddress: BASE_ADDR,
    minAmountMicroUsdc: 25_000,
  })
  assert.equal(verified.ok, true)
  if (verified.ok) {
    assert.equal(verified.payment.network, "solana")
    assert.equal(verified.payment.amountMicroUsdc, 25_000)
    assert.equal(verified.payment.txSignature, "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM")
  }

  // Underpayment refused
  const underpaid = verifyX402PaymentEnvelope({
    headerValue: validHeader,
    expectedSolanaAddress: SOL_ADDR,
    minAmountMicroUsdc: 50_000,
  })
  assert.equal(underpaid.ok, false)

  // Wrong recipient refused
  const wrongRecipient = Buffer.from(
    JSON.stringify({
      network: SOLANA_MAINNET_CAIP2,
      payload: {
        payTo: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
        amount: "25000",
        txSignature: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM",
      },
    }),
  ).toString("base64")
  assert.equal(
    verifyX402PaymentEnvelope({
      headerValue: wrongRecipient,
      expectedSolanaAddress: SOL_ADDR,
      minAmountMicroUsdc: 25_000,
    }).ok,
    false,
  )
})

test("validateX402EndpointProposal rejects banned legacy processor names and computes stable SHA-256 artifact hash", () => {
  const banned = validateX402EndpointProposal({
    slug: "checkout",
    title: "Stripe fallback link",
    priceUsdc: 5,
    responsePayload: '{"ok":true}',
  })
  assert.equal(banned.ok, false)

  const valid = validateX402EndpointProposal({
    slug: "Deep Signal Feed",
    title: "Daily DeFi Signal Feed",
    description: "Curated daily alpha feed settled in USDC",
    priceUsdc: 0.25,
    payloadKind: "json",
    responsePayload: '{"signals":["solana-x402-growth"]}',
    buoyListed: true,
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.proposal.slug, "deep-signal-feed")
    assert.equal(valid.proposal.priceMicroUsdc, 250_000)
    assert.equal(computeCommerceProposalHash(valid.proposal).length, 64)
  }
})

test("computeVenturePnl calculates 7-day and all-time earned USDC, agent spend, net margin, and ROI multiple", () => {
  const now = Date.parse("2026-12-01T00:00:00Z")
  const pnl = computeVenturePnl({
    nowMs: now,
    revenues: [
      { source: "moonpay_commerce", network: "solana", amountMicroUsdc: 400_000_000, occurredAt: "2026-11-29T12:00:00Z" },
      { source: "x402", network: "base", amountMicroUsdc: 12_000_000, occurredAt: "2026-11-30T18:00:00Z" },
      { source: "moonpay_commerce", network: "solana", amountMicroUsdc: 100_000_000, occurredAt: "2026-11-01T00:00:00Z" },
    ],
    spends: [
      { spentCents: 6300, createdAt: "2026-11-28T10:00:00Z" },
      { spentCents: 1200, createdAt: "2026-11-02T10:00:00Z" },
    ],
  })

  // 7-day: $412.00 earned vs $63.00 agent spend = +$349.00 net (Bonnet's exact Speedrun metric!)
  assert.equal(pnl.sevenDay.earnedUsdc, 412)
  assert.equal(pnl.sevenDay.agentSpendUsd, 63)
  assert.equal(pnl.sevenDay.netUsd, 349)
  assert.equal(pnl.sevenDay.moonpayCommerceUsdc, 400)
  assert.equal(pnl.sevenDay.x402Usdc, 12)
  assert.equal(pnl.sevenDay.roiMultiple, 6.54)

  // All-time: $512.00 earned vs $75.00 spend = +$437.00 net
  assert.equal(pnl.allTime.earnedUsdc, 512)
  assert.equal(pnl.allTime.agentSpendUsd, 75)
  assert.equal(pnl.allTime.netUsd, 437)
})

test("normalizeConnectorRejectionFeedback trims coaching notes and ignores bare rejections", () => {
  assert.equal(normalizeConnectorRejectionFeedback("  price it at $0.50 USDC instead  "), "price it at $0.50 USDC instead")
  assert.equal(normalizeConnectorRejectionFeedback("no"), null)
  assert.equal(normalizeConnectorRejectionFeedback(null), null)
})

test("verifyOnChainUsdcSettlement verifies Solana SPL USDC balance delta and Base ERC-20 Transfer logs", async () => {
  const solGood = await verifyOnChainUsdcSettlement({
    network: "solana",
    txSignature: "5SolSigTest1234567890",
    expectedPayTo: SOL_ADDR,
    minAmountMicroUsdc: 2_500_000,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          result: {
            meta: {
              err: null,
              preTokenBalances: [
                { mint: SOLANA_USDC_MINT, owner: SOL_ADDR, uiTokenAmount: { amount: "1000000" } },
              ],
              postTokenBalances: [
                { mint: SOLANA_USDC_MINT, owner: SOL_ADDR, uiTokenAmount: { amount: "3500000" } },
              ],
            },
          },
        }),
        { status: 200 },
      ),
  })
  assert.deepEqual(solGood, { ok: true, confirmedAmountMicroUsdc: 2_500_000 })

  const solShort = await verifyOnChainUsdcSettlement({
    network: "solana",
    txSignature: "5SolSigShort",
    expectedPayTo: SOL_ADDR,
    minAmountMicroUsdc: 5_000_000,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          result: {
            meta: {
              err: null,
              preTokenBalances: [],
              postTokenBalances: [
                { mint: SOLANA_USDC_MINT, owner: SOL_ADDR, uiTokenAmount: { amount: "1000000" } },
              ],
            },
          },
        }),
        { status: 200 },
      ),
  })
  assert.deepEqual(solShort, { ok: false, error: "solana_usdc_transfer_insufficient" })

  const paddedRecipient = `0x000000000000000000000000${BASE_ADDR.slice(2).toLowerCase()}`
  const baseGood = await verifyOnChainUsdcSettlement({
    network: "base",
    txSignature: "0x" + "ab".repeat(32),
    expectedPayTo: BASE_ADDR,
    minAmountMicroUsdc: 12_000_000,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          result: {
            status: "0x1",
            logs: [
              {
                address: BASE_USDC_CONTRACT,
                topics: [
                  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                  "0x0000000000000000000000001111111111111111111111111111111111111111",
                  paddedRecipient,
                ],
                data: "0x" + (12_000_000).toString(16),
              },
            ],
          },
        }),
        { status: 200 },
      ),
  })
  assert.deepEqual(baseGood, { ok: true, confirmedAmountMicroUsdc: 12_000_000 })
})
