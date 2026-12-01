// Pure Entrepreneur USDC Revenue Rail, Seller-Side x402 Protocol, MoonPay Commerce
// Paylink + Webhook HMAC Verification, Approval-Gated Revenue Proposals, and Venture P&L.
//
// Zero external/framework imports (`node:crypto` only) so `node --test` executes
// directly under Node 25.
//
// Standing invariants:
//   1. Crypto-first USDC only (MoonPay Commerce + x402). Zero Stripe anywhere.
//   2. x402 network priority: Solana USDC FIRST, Base USDC SECOND.
//   3. Creating a paylink is selling (no confirmation needed). Changing payout
//      addresses or publishing/re-pricing an x402 product endpoint requires
//      explicit owner Y/N confirmation (staged in `decisions` + Dinghy connector).

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
export const BASE_MAINNET_CAIP2 = "eip155:8453"
export const BASE_USDC_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"

export const COMMERCE_WEBHOOK_REPLAY_WINDOW_SECONDS = 300
export const DEFAULT_COMMERCE_CHECKOUT_BASE = "https://buy.moonpay.com/v2/commerce/pay"

const SOLANA_BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const BASE_EVM_RE = /^0x[a-fA-F0-9]{40}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/
const WORKSPACE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/
const TX_SIG_RE = /^[A-Za-z0-9_x:-]{16,160}$/

export type UsdcNetwork = "solana" | "base"

export interface X402AcceptOption {
  scheme: "exact"
  network: string
  asset: string
  amount: string
  payTo: string
  maxTimeoutSeconds: number
  extra: {
    name: "USDC"
    decimals: 6
    chain: UsdcNetwork
    resourceTitle: string
  }
}

export interface X402ChallengeEnvelope {
  x402Version: 1
  error: string
  resource: string
  accepts: X402AcceptOption[]
}

export interface VerifiedX402Payment {
  network: UsdcNetwork
  amountMicroUsdc: number
  payTo: string
  payerAddress: string | null
  txSignature: string
}

export type CommerceProposal =
  | {
      kind: "x402_endpoint"
      slug: string
      title: string
      description: string
      priceUsdc: number
      priceMicroUsdc: number
      networks: UsdcNetwork[]
      payloadKind: "json" | "markdown"
      responsePayload: string
      buoyListed: boolean
      projectId: string | null
    }
  | {
      kind: "payout_change"
      solanaUsdcAddress: string | null
      baseUsdcAddress: string | null
      reason: string
    }

export interface CommerceConnectorAction {
  kind: "commerce_proposal"
  decisionId: string
  proposalKind: CommerceProposal["kind"]
  targetLabel: string
}

export interface RevenueEventSample {
  source: "moonpay_commerce" | "x402"
  network: UsdcNetwork
  amountMicroUsdc: number
  occurredAt: string
  projectId?: string | null
  endpointId?: string | null
  memo?: string | null
}

export interface SpendRunSample {
  spentCents: number
  createdAt: string
  projectId?: string | null
}

export interface VenturePnlWindow {
  earnedUsdc: number
  agentSpendUsd: number
  netUsd: number
  roiMultiple: number | null
  paymentCount: number
  moonpayCommerceUsdc: number
  x402Usdc: number
  solanaUsdc: number
  baseUsdc: number
}

export interface VenturePnlReport {
  sevenDay: VenturePnlWindow
  allTime: VenturePnlWindow
}

// ── Crypto Sealing (AES-256-GCM with workspace_id AAD) ───────────────────────

export function deriveCommerceSealKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw =
    env.COMMERCE_CONNECT_ENC_KEY?.trim() ||
    env.SHIPYARD_CONNECT_ENC_KEY?.trim() ||
    env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ""
  if (raw.length < 16) {
    throw new Error("Commerce encryption secret not configured")
  }
  return createHash("sha256").update(`dock:commerce-connect:v1:${raw}`, "utf8").digest()
}

export function sealCommerceSecret(plain: string, key32: Buffer, workspaceId: string): string {
  if (key32.length !== 32) throw new Error("sealCommerceSecret requires a 32-byte key")
  const ws = workspaceId.trim().toLowerCase()
  if (!ws) throw new Error("workspaceId is required for AAD binding")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key32, iv)
  cipher.setAAD(Buffer.from(`dock:commerce-ws:${ws}`, "utf8"))
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return ["cmv1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".")
}

export function unsealCommerceSecret(blob: string, key32: Buffer, workspaceId: string): string {
  if (key32.length !== 32) throw new Error("unsealCommerceSecret requires a 32-byte key")
  const parts = typeof blob === "string" ? blob.split(".") : []
  if (parts.length !== 4 || parts[0] !== "cmv1" || !parts[1] || !parts[2] || !parts[3]) {
    throw new Error("Unrecognized commerce ciphertext")
  }
  const [, ivB64, tagB64, ctB64] = parts
  const decipher = createDecipheriv("aes-256-gcm", key32, Buffer.from(ivB64, "base64url"))
  decipher.setAAD(Buffer.from(`dock:commerce-ws:${workspaceId.trim().toLowerCase()}`, "utf8"))
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"))
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8")
}

// ── Address, Slug & Micro-USDC Validation ────────────────────────────────────

export function validateSolanaUsdcAddress(raw: unknown): { ok: true; address: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "Solana USDC address is required." }
  }
  const trimmed = raw.trim()
  if (!SOLANA_BASE58_RE.test(trimmed)) {
    return { ok: false, error: "Invalid Solana address (expected 32-44 base58 characters)." }
  }
  return { ok: true, address: trimmed }
}

export function validateBaseUsdcAddress(raw: unknown): { ok: true; address: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "Base USDC address is required." }
  }
  const trimmed = raw.trim()
  if (!BASE_EVM_RE.test(trimmed)) {
    return { ok: false, error: "Invalid Base address (expected 0x followed by 40 hex characters)." }
  }
  return { ok: true, address: trimmed }
}

export function deriveWorkspaceCommerceSlug(workspaceId: string, preferredSlug?: string | null): string {
  if (typeof preferredSlug === "string" && preferredSlug.trim()) {
    const cleaned = preferredSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/g, "")
    if (WORKSPACE_SLUG_RE.test(cleaned)) return cleaned
  }
  const hex = workspaceId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 12)
  return `ws-${hex || "venture"}`
}

export function normalizeEndpointSlug(raw: unknown): { ok: true; slug: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "Endpoint slug is required." }
  }
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
  if (!SLUG_RE.test(cleaned)) {
    return { ok: false, error: "Slug must be 3-48 lowercase letters, digits, or hyphens." }
  }
  return { ok: true, slug: cleaned }
}

export function usdcToMicro(priceUsdc: number): number {
  if (!Number.isFinite(priceUsdc) || priceUsdc <= 0) {
    throw new Error("USDC amount must be positive")
  }
  const micro = Math.round(priceUsdc * 1_000_000)
  if (micro < 100 || micro > 100_000_000_000) {
    throw new Error("USDC price must be between $0.0001 and $100,000")
  }
  return micro
}

export function microToUsdc(micro: number | string | bigint): number {
  const n = typeof micro === "bigint" ? Number(micro) : Number(micro)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n) / 1_000_000
}

// ── MoonPay Commerce Paylinks & Signed Webhooks ──────────────────────────────

export function buildMoonPayCommercePaylink(input: {
  checkoutBaseUrl?: string | null
  workspaceId: string
  workspaceSlug: string
  projectId?: string | null
  title: string
  priceUsdc: number
  solanaAddress?: string | null
  baseAddress?: string | null
  memo?: string | null
}): {
  paylinkId: string
  checkoutUrl: string
  preferredNetwork: UsdcNetwork
  receivingAddress: string
  currencyCode: "usdc_sol" | "usdc_base"
  amountUsdc: number
} {
  const micro = usdcToMicro(input.priceUsdc)
  const amountUsdc = microToUsdc(micro)

  // Standing order: Solana USDC first, then Base USDC.
  let preferredNetwork: UsdcNetwork
  let receivingAddress: string
  let currencyCode: "usdc_sol" | "usdc_base"

  if (input.solanaAddress?.trim()) {
    const v = validateSolanaUsdcAddress(input.solanaAddress)
    if (!v.ok) throw new Error(v.error)
    preferredNetwork = "solana"
    receivingAddress = v.address
    currencyCode = "usdc_sol"
  } else if (input.baseAddress?.trim()) {
    const v = validateBaseUsdcAddress(input.baseAddress)
    if (!v.ok) throw new Error(v.error)
    preferredNetwork = "base"
    receivingAddress = v.address
    currencyCode = "usdc_base"
  } else {
    throw new Error("Connect a Solana or Base USDC receiving address in Settings -> Connections first.")
  }

  const paylinkId = `mpl_${randomBytes(9).toString("base64url")}`
  const base = (input.checkoutBaseUrl?.trim() || DEFAULT_COMMERCE_CHECKOUT_BASE).replace(/\/+$/, "")
  const url = new URL(base)
  url.searchParams.set("currencyCode", currencyCode)
  url.searchParams.set("baseCurrencyCode", "usd")
  url.searchParams.set("baseCurrencyAmount", amountUsdc.toFixed(amountUsdc < 0.01 ? 6 : 2))
  url.searchParams.set("walletAddress", receivingAddress)
  url.searchParams.set("externalTransactionId", paylinkId)
  url.searchParams.set("workspace", input.workspaceSlug)
  if (input.projectId) url.searchParams.set("projectId", input.projectId)
  if (input.title.trim()) url.searchParams.set("item", input.title.trim().slice(0, 120))
  if (input.memo?.trim()) url.searchParams.set("memo", input.memo.trim().slice(0, 160))

  return {
    paylinkId,
    checkoutUrl: url.toString(),
    preferredNetwork,
    receivingAddress,
    currencyCode,
    amountUsdc,
  }
}

/**
 * Verifies MoonPay Commerce webhook HMAC-SHA256 signatures.
 * Supports both:
 *   - `Moonpay-Signature-V2: t=<unixSeconds>,s=<hexHmac>` (HMAC over `${t}.${rawBody}`)
 *   - `x-commerce-signature: <hexHmac>` + `x-commerce-timestamp: <unixSeconds>`
 */
export function signCommerceWebhookPayload(secret: string, timestampSeconds: number, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestampSeconds}.${rawBody}`, "utf8").digest("hex")
}

export function verifyCommerceWebhookSignature(input: {
  secret: string | null | undefined
  rawBody: string
  moonpayHeader?: string | null
  signatureHeader?: string | null
  timestampHeader?: string | null
  nowSeconds?: number
  windowSeconds?: number
}): { ok: true } | { ok: false; reason: string } {
  const secret = input.secret?.trim()
  if (!secret) return { ok: false, reason: "missing_webhook_secret" }

  let ts: number | null = null
  let sigHex = ""

  if (input.moonpayHeader?.trim()) {
    const parts = Object.fromEntries(
      input.moonpayHeader
        .split(",")
        .map((kv) => kv.trim().split("=", 2))
        .filter((pair) => pair.length === 2),
    )
    if (parts.t && /^\d{1,12}$/.test(parts.t)) ts = Number(parts.t)
    if (parts.s) sigHex = parts.s.trim()
  } else if (input.signatureHeader?.trim() && input.timestampHeader?.trim()) {
    if (/^\d{1,12}$/.test(input.timestampHeader.trim())) {
      ts = Number(input.timestampHeader.trim())
    }
    sigHex = input.signatureHeader.trim().replace(/^sha256=/i, "")
  }

  if (ts === null || !/^[0-9a-f]{64}$/i.test(sigHex)) {
    return { ok: false, reason: "malformed_signature" }
  }

  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const windowSec = input.windowSeconds ?? COMMERCE_WEBHOOK_REPLAY_WINDOW_SECONDS
  if (Math.abs(nowSec - ts) > windowSec) {
    return { ok: false, reason: "stale_timestamp" }
  }

  const expected = Buffer.from(signCommerceWebhookPayload(secret, ts, input.rawBody), "hex")
  const provided = Buffer.from(sigHex, "hex")
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return { ok: false, reason: "invalid_signature" }
  }

  return { ok: true }
}

export interface ParsedCommerceInflow {
  settled: boolean
  externalEventId: string
  network: UsdcNetwork
  amountMicroUsdc: number
  txSignature: string | null
  payerAddress: string | null
  projectId: string | null
  memo: string | null
}

export function parseCommerceWebhookInflow(rawBody: unknown):
  | { ok: true; data: ParsedCommerceInflow }
  | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, error: "Webhook body must be a JSON object." }
  }
  const root = rawBody as Record<string, unknown>
  const nested =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : root

  const rawStatus = String(nested.status ?? root.status ?? root.type ?? "").toLowerCase()
  const isSettled =
    rawStatus === "completed" ||
    rawStatus === "settled" ||
    rawStatus === "paid" ||
    rawStatus === "payment.completed" ||
    rawStatus === "charge.completed"

  const externalId = String(
    nested.externalTransactionId ?? nested.id ?? root.id ?? root.eventId ?? "",
  ).trim()
  if (externalId.length < 4 || externalId.length > 200) {
    return { ok: false, error: "Missing valid external event id." }
  }

  const rawCurrency = String(
    nested.currencyCode ?? nested.currency ?? nested.asset ?? "usdc_sol",
  ).toLowerCase()
  if (!rawCurrency.includes("usdc")) {
    return { ok: false, error: "Only USDC settlements are accepted." }
  }

  const rawNetwork = String(nested.network ?? nested.chain ?? rawCurrency).toLowerCase()
  const network: UsdcNetwork = rawNetwork.includes("base") || rawNetwork.includes("8453") ? "base" : "solana"

  const rawAmount = Number(
    nested.quoteCurrencyAmount ?? nested.amountUsdc ?? nested.baseCurrencyAmount ?? nested.amount ?? NaN,
  )
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { ok: false, error: "Invalid positive USDC settlement amount." }
  }
  const amountMicroUsdc = Math.round(rawAmount * 1_000_000)

  const txSignature =
    typeof nested.cryptoTransactionId === "string" && nested.cryptoTransactionId.trim()
      ? nested.cryptoTransactionId.trim().slice(0, 160)
      : typeof nested.txSignature === "string" && nested.txSignature.trim()
        ? nested.txSignature.trim().slice(0, 160)
        : null

  const payerAddress =
    typeof nested.payerAddress === "string" && nested.payerAddress.trim()
      ? nested.payerAddress.trim().slice(0, 120)
      : null

  const meta =
    nested.metadata && typeof nested.metadata === "object" && !Array.isArray(nested.metadata)
      ? (nested.metadata as Record<string, unknown>)
      : {}
  const projectId =
    typeof nested.projectId === "string" && nested.projectId.trim()
      ? nested.projectId.trim()
      : typeof meta.projectId === "string" && meta.projectId.trim()
        ? meta.projectId.trim()
        : null

  const memo =
    typeof nested.memo === "string" && nested.memo.trim()
      ? nested.memo.trim().slice(0, 280)
      : typeof meta.memo === "string" && meta.memo.trim()
        ? meta.memo.trim().slice(0, 280)
        : null

  return {
    ok: true,
    data: {
      settled: isSettled,
      externalEventId: externalId,
      network,
      amountMicroUsdc,
      txSignature,
      payerAddress,
      projectId,
      memo,
    },
  }
}

// ── Seller-Side x402 Protocol (Solana USDC First, Base USDC Second) ──────────

export function buildX402Challenge(input: {
  resourceUrl: string
  title: string
  priceMicroUsdc: number
  solanaAddress?: string | null
  baseAddress?: string | null
  networks?: ReadonlyArray<string> | null
}): { body: X402ChallengeEnvelope; paymentRequiredHeader: string } {
  const allowed = new Set(
    (input.networks && input.networks.length > 0 ? input.networks : ["solana", "base"]).map((n) =>
      n.trim().toLowerCase(),
    ),
  )

  const accepts: X402AcceptOption[] = []

  // Standing invariant: Solana USDC MUST come first, Base USDC second.
  if (allowed.has("solana") && input.solanaAddress?.trim()) {
    accepts.push({
      scheme: "exact",
      network: SOLANA_MAINNET_CAIP2,
      asset: SOLANA_USDC_MINT,
      amount: String(Math.round(input.priceMicroUsdc)),
      payTo: input.solanaAddress.trim(),
      maxTimeoutSeconds: 60,
      extra: {
        name: "USDC",
        decimals: 6,
        chain: "solana",
        resourceTitle: input.title.slice(0, 120),
      },
    })
  }

  if (allowed.has("base") && input.baseAddress?.trim()) {
    accepts.push({
      scheme: "exact",
      network: BASE_MAINNET_CAIP2,
      asset: BASE_USDC_CONTRACT,
      amount: String(Math.round(input.priceMicroUsdc)),
      payTo: input.baseAddress.trim(),
      maxTimeoutSeconds: 60,
      extra: {
        name: "USDC",
        decimals: 6,
        chain: "base",
        resourceTitle: input.title.slice(0, 120),
      },
    })
  }

  const body: X402ChallengeEnvelope = {
    x402Version: 1,
    error: "X-PAYMENT header with settled USDC proof is required",
    resource: input.resourceUrl,
    accepts,
  }

  const paymentRequiredHeader = Buffer.from(JSON.stringify(body), "utf8").toString("base64")
  return { body, paymentRequiredHeader }
}

/**
 * Validates an inbound `X-PAYMENT` / `PAYMENT-SIGNATURE` header (base64 JSON or raw JSON)
 * against the venture's configured Solana/Base USDC addresses and endpoint price floor.
 */
export function verifyX402PaymentEnvelope(input: {
  headerValue: string | null | undefined
  expectedSolanaAddress?: string | null
  expectedBaseAddress?: string | null
  minAmountMicroUsdc: number
}): { ok: true; payment: VerifiedX402Payment } | { ok: false; error: string } {
  const raw = (input.headerValue ?? "").trim()
  if (!raw) return { ok: false, error: "missing_payment_header" }

  let parsed: Record<string, unknown> | null = null
  try {
    const jsonStr = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")
    const obj = JSON.parse(jsonStr) as unknown
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      parsed = obj as Record<string, unknown>
    }
  } catch {
    return { ok: false, error: "malformed_payment_envelope" }
  }
  if (!parsed) return { ok: false, error: "malformed_payment_envelope" }

  const payload =
    parsed.payload && typeof parsed.payload === "object" && !Array.isArray(parsed.payload)
      ? (parsed.payload as Record<string, unknown>)
      : parsed

  const rawNet = String(parsed.network ?? payload.network ?? "").toLowerCase()
  let network: UsdcNetwork
  let expectedPayTo: string | null = null

  if (rawNet.includes("solana")) {
    network = "solana"
    expectedPayTo = input.expectedSolanaAddress?.trim() || null
  } else if (rawNet.includes("base") || rawNet.includes("8453")) {
    network = "base"
    expectedPayTo = input.expectedBaseAddress?.trim() || null
  } else {
    return { ok: false, error: "unsupported_x402_network" }
  }

  if (!expectedPayTo) {
    return { ok: false, error: `workspace_missing_${network}_address` }
  }

  const payTo = String(payload.payTo ?? payload.to ?? parsed.payTo ?? "").trim()
  const matchesAddress =
    network === "base"
      ? payTo.toLowerCase() === expectedPayTo.toLowerCase()
      : payTo === expectedPayTo
  if (!matchesAddress) {
    return { ok: false, error: "recipient_mismatch" }
  }

  const rawAmount = Number(payload.amount ?? parsed.amount ?? NaN)
  if (!Number.isFinite(rawAmount) || Math.round(rawAmount) < Math.round(input.minAmountMicroUsdc)) {
    return { ok: false, error: "insufficient_payment_amount" }
  }

  const txSignature = String(
    payload.txSignature ?? payload.signature ?? payload.txHash ?? parsed.txSignature ?? parsed.signature ?? "",
  ).trim()
  if (!TX_SIG_RE.test(txSignature)) {
    return { ok: false, error: "missing_or_invalid_tx_signature" }
  }

  const payerAddress =
    typeof payload.from === "string" && payload.from.trim()
      ? payload.from.trim().slice(0, 120)
      : typeof payload.payer === "string" && payload.payer.trim()
        ? payload.payer.trim().slice(0, 120)
        : null

  return {
    ok: true,
    payment: {
      network,
      amountMicroUsdc: Math.round(rawAmount),
      payTo: expectedPayTo,
      payerAddress,
      txSignature,
    },
  }
}

// ── Approval-Gated Revenue Proposals (Inbox + Dinghy Y/N Bridge) ─────────────

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`
}

export function computeCommerceProposalHash(proposal: CommerceProposal): string {
  return createHash("sha256").update(canonicalJson(proposal), "utf8").digest("hex")
}

export function isCommerceProposalArtifactRef(artifactRef: string | null | undefined): boolean {
  return typeof artifactRef === "string" && artifactRef.startsWith("commerce:")
}

export function validateX402EndpointProposal(input: {
  slug: unknown
  title: unknown
  description?: unknown
  priceUsdc: unknown
  networks?: unknown
  payloadKind?: unknown
  responsePayload: unknown
  buoyListed?: unknown
  projectId?: unknown
}): { ok: true; proposal: Extract<CommerceProposal, { kind: "x402_endpoint" }> } | { ok: false; error: string } {
  const slugRes = normalizeEndpointSlug(input.slug)
  if (!slugRes.ok) return slugRes

  const title = typeof input.title === "string" ? input.title.trim() : ""
  if (title.length < 2 || title.length > 140) {
    return { ok: false, error: "Endpoint title must be between 2 and 140 characters." }
  }
  if (/stripe/i.test(title) || /stripe/i.test(String(input.description ?? ""))) {
    return { ok: false, error: "Dock endpoints accept USDC only (MoonPay Commerce and x402; never Stripe)." }
  }

  const priceNum = typeof input.priceUsdc === "number" ? input.priceUsdc : Number(input.priceUsdc)
  let priceMicroUsdc: number
  try {
    priceMicroUsdc = usdcToMicro(priceNum)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid USDC price" }
  }

  const rawNets = Array.isArray(input.networks) ? input.networks : ["solana", "base"]
  const networks: UsdcNetwork[] = []
  if (rawNets.some((n) => String(n).toLowerCase() === "solana")) networks.push("solana")
  if (rawNets.some((n) => String(n).toLowerCase() === "base")) networks.push("base")
  if (networks.length === 0) networks.push("solana", "base")

  const payloadKind = input.payloadKind === "markdown" ? "markdown" : "json"
  const rawPayload =
    typeof input.responsePayload === "string"
      ? input.responsePayload.trim()
      : JSON.stringify(input.responsePayload ?? {})
  if (!rawPayload || rawPayload.length > 60_000) {
    return { ok: false, error: "responsePayload must be between 1 and 60,000 characters." }
  }
  if (payloadKind === "json") {
    try {
      JSON.parse(rawPayload)
    } catch {
      return { ok: false, error: "responsePayload must be valid JSON when payloadKind is 'json'." }
    }
  }

  const description = typeof input.description === "string" ? input.description.trim().slice(0, 1000) : ""
  const buoyListed = Boolean(input.buoyListed)
  const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null

  return {
    ok: true,
    proposal: {
      kind: "x402_endpoint",
      slug: slugRes.slug,
      title,
      description,
      priceUsdc: microToUsdc(priceMicroUsdc),
      priceMicroUsdc,
      networks,
      payloadKind,
      responsePayload: rawPayload,
      buoyListed,
      projectId,
    },
  }
}

export function validatePayoutChangeProposal(input: {
  solanaUsdcAddress?: unknown
  baseUsdcAddress?: unknown
  reason?: unknown
}): { ok: true; proposal: Extract<CommerceProposal, { kind: "payout_change" }> } | { ok: false; error: string } {
  let sol: string | null = null
  let base: string | null = null

  if (typeof input.solanaUsdcAddress === "string" && input.solanaUsdcAddress.trim()) {
    const r = validateSolanaUsdcAddress(input.solanaUsdcAddress)
    if (!r.ok) return r
    sol = r.address
  }
  if (typeof input.baseUsdcAddress === "string" && input.baseUsdcAddress.trim()) {
    const r = validateBaseUsdcAddress(input.baseUsdcAddress)
    if (!r.ok) return r
    base = r.address
  }
  if (!sol && !base) {
    return { ok: false, error: "Provide at least a Solana or Base USDC payout address." }
  }

  const reason =
    typeof input.reason === "string" && input.reason.trim().length >= 4
      ? input.reason.trim().slice(0, 400)
      : "Update venture USDC payout address"

  return {
    ok: true,
    proposal: {
      kind: "payout_change",
      solanaUsdcAddress: sol,
      baseUsdcAddress: base,
      reason,
    },
  }
}

export function parseCommerceConnectorAction(raw: unknown): CommerceConnectorAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.kind !== "commerce_proposal") return null
  if (typeof r.decisionId !== "string" || !r.decisionId.trim()) return null
  if (r.proposalKind !== "x402_endpoint" && r.proposalKind !== "payout_change") return null
  return {
    kind: "commerce_proposal",
    decisionId: r.decisionId.trim(),
    proposalKind: r.proposalKind,
    targetLabel: typeof r.targetLabel === "string" ? r.targetLabel : "USDC Commerce",
  }
}

// ── Venture P&L Computation (Earned USDC vs. Agent Spend) ────────────────────

function computeWindowPnl(
  revenues: ReadonlyArray<RevenueEventSample>,
  spends: ReadonlyArray<SpendRunSample>,
): VenturePnlWindow {
  let totalMicro = 0
  let commerceMicro = 0
  let x402Micro = 0
  let solMicro = 0
  let baseMicro = 0

  for (const rev of revenues) {
    const m = Math.max(0, Math.round(rev.amountMicroUsdc))
    totalMicro += m
    if (rev.source === "moonpay_commerce") commerceMicro += m
    else x402Micro += m
    if (rev.network === "base") baseMicro += m
    else solMicro += m
  }

  let totalSpendCents = 0
  for (const s of spends) {
    if (Number.isFinite(s.spentCents) && s.spentCents > 0) {
      totalSpendCents += Math.round(s.spentCents)
    }
  }

  const earnedUsdc = Math.round(totalMicro / 10_000) / 100
  const agentSpendUsd = Math.round(totalSpendCents) / 100
  const netUsd = Math.round((earnedUsdc - agentSpendUsd) * 100) / 100
  const roiMultiple =
    agentSpendUsd > 0 ? Math.round((earnedUsdc / agentSpendUsd) * 100) / 100 : null

  return {
    earnedUsdc,
    agentSpendUsd,
    netUsd,
    roiMultiple,
    paymentCount: revenues.length,
    moonpayCommerceUsdc: Math.round(commerceMicro / 10_000) / 100,
    x402Usdc: Math.round(x402Micro / 10_000) / 100,
    solanaUsdc: Math.round(solMicro / 10_000) / 100,
    baseUsdc: Math.round(baseMicro / 10_000) / 100,
  }
}

export function computeVenturePnl(input: {
  revenues: ReadonlyArray<RevenueEventSample>
  spends: ReadonlyArray<SpendRunSample>
  nowMs?: number
}): VenturePnlReport {
  const now = input.nowMs ?? Date.now()
  const cutoffMs = now - 7 * 86_400_000

  const rev7d = input.revenues.filter((r) => {
    const t = Date.parse(r.occurredAt)
    return Number.isFinite(t) && t >= cutoffMs
  })
  const spend7d = input.spends.filter((s) => {
    const t = Date.parse(s.createdAt)
    return Number.isFinite(t) && t >= cutoffMs
  })

  return {
    sevenDay: computeWindowPnl(rev7d, spend7d),
    allTime: computeWindowPnl(input.revenues, input.spends),
  }
}

// ── On-Chain Solana & Base USDC Transfer Verification + Rejection Feedback ───

const ERC20_TRANSFER_TOPIC0 =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

export function normalizeConnectorRejectionFeedback(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.replace(/\s+/g, " ").trim()
  if (trimmed.length < 4) return null
  return trimmed.slice(0, 600)
}

export async function verifyOnChainUsdcSettlement(params: {
  network: UsdcNetwork
  txSignature: string
  expectedPayTo: string
  minAmountMicroUsdc: number
  solanaRpcUrl?: string
  baseRpcUrl?: string
  fetchImpl?: typeof fetch
}): Promise<{ ok: true; confirmedAmountMicroUsdc: number } | { ok: false; error: string }> {
  const doFetch = params.fetchImpl ?? fetch

  if (params.network === "solana") {
    const rpcUrl = params.solanaRpcUrl?.trim() || "https://api.mainnet-beta.solana.com"
    let rpcJson: unknown
    try {
      const res = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            params.txSignature,
            {
              encoding: "jsonParsed",
              maxSupportedTransactionVersion: 0,
              commitment: "confirmed",
            },
          ],
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return { ok: false, error: `solana_rpc_http_${res.status}` }
      rpcJson = await res.json()
    } catch {
      return { ok: false, error: "solana_rpc_unreachable" }
    }

    const result = (rpcJson as { result?: Record<string, unknown> | null } | null)?.result
    if (!result || typeof result !== "object") {
      return { ok: false, error: "solana_tx_not_found" }
    }
    const meta = (result.meta ?? null) as Record<string, unknown> | null
    if (!meta || meta.err !== null) {
      return { ok: false, error: "solana_tx_failed" }
    }

    interface TokenBalanceEntry {
      accountIndex?: number
      mint?: string
      owner?: string
      uiTokenAmount?: { amount?: string }
    }
    const pre = Array.isArray(meta.preTokenBalances) ? (meta.preTokenBalances as TokenBalanceEntry[]) : []
    const post = Array.isArray(meta.postTokenBalances) ? (meta.postTokenBalances as TokenBalanceEntry[]) : []

    const zero = BigInt(0)
    let preSum = zero
    let postSum = zero
    for (const b of pre) {
      if (b.mint === SOLANA_USDC_MINT && b.owner === params.expectedPayTo) {
        preSum += BigInt(b.uiTokenAmount?.amount ?? "0")
      }
    }
    for (const b of post) {
      if (b.mint === SOLANA_USDC_MINT && b.owner === params.expectedPayTo) {
        postSum += BigInt(b.uiTokenAmount?.amount ?? "0")
      }
    }

    const delta = postSum > preSum ? postSum - preSum : zero
    if (delta < BigInt(Math.round(params.minAmountMicroUsdc))) {
      return { ok: false, error: "solana_usdc_transfer_insufficient" }
    }
    return { ok: true, confirmedAmountMicroUsdc: Number(delta) }
  }

  // Base Mainnet ERC-20 USDC Transfer log verification
  const rpcUrl = params.baseRpcUrl?.trim() || "https://mainnet.base.org"
  let rpcJson: unknown
  try {
    const res = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_getTransactionReceipt",
        params: [params.txSignature],
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return { ok: false, error: `base_rpc_http_${res.status}` }
    rpcJson = await res.json()
  } catch {
    return { ok: false, error: "base_rpc_unreachable" }
  }

  const receipt = (rpcJson as { result?: Record<string, unknown> | null } | null)?.result
  if (!receipt || typeof receipt !== "object") {
    return { ok: false, error: "base_tx_not_found" }
  }
  if (String(receipt.status ?? "").toLowerCase() !== "0x1") {
    return { ok: false, error: "base_tx_reverted" }
  }

  interface EvmLog {
    address?: string
    topics?: string[]
    data?: string
  }
  const logs = Array.isArray(receipt.logs) ? (receipt.logs as EvmLog[]) : []
  const expectedRecipientLower = params.expectedPayTo.trim().toLowerCase()
  const baseUsdcLower = BASE_USDC_CONTRACT.toLowerCase()

  let received = BigInt(0)
  for (const log of logs) {
    if (String(log.address ?? "").toLowerCase() !== baseUsdcLower) continue
    const topics = Array.isArray(log.topics) ? log.topics : []
    if (topics.length < 3 || String(topics[0] ?? "").toLowerCase() !== ERC20_TRANSFER_TOPIC0) continue
    const topicTo = `0x${String(topics[2] ?? "").slice(-40).toLowerCase()}`
    if (topicTo !== expectedRecipientLower) continue
    try {
      received += BigInt(log.data && log.data !== "0x" ? log.data : "0x0")
    } catch {
      // ignore malformed log data
    }
  }

  if (received < BigInt(Math.round(params.minAmountMicroUsdc))) {
    return { ok: false, error: "base_usdc_transfer_insufficient" }
  }
  return { ok: true, confirmedAmountMicroUsdc: Number(received) }
}
