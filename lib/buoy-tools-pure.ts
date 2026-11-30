// Pure Buoy x402 catalog ranking, URL resolution, spend-cap gating, and 402 challenge decoding.
// Zero I/O and zero external imports so `node --test` runs this file directly under Node 25.

export const DEFAULT_BUOY_CATALOG_ORIGIN = "https://openshipyard.xyz"
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,80}$/

export interface BuoyRegistryEntry {
  slug: string
  name: string
  description?: string
  base_url?: string
  capabilities?: string[]
  cost?: {
    model?: string
    per_call?: number | null
    currency?: string
    free_tier_calls?: number | null
  }
  endpoints_count?: number
}

export interface RankedBuoyApi {
  slug: string
  name: string
  description: string
  baseUrl: string
  perCallUsd: number
  freeTierCalls: number | null
  endpointsCount: number
  capabilities: string[]
  score: number
}

export interface DecodedX402Challenge {
  scheme: string | null
  network: string | null
  amountRaw: string | null
  amountUsdc: number | null
  payTo: string | null
  asset: string | null
  description: string | null
}

function tokenize(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2),
    ),
  )
}

export function normalizeBuoySlug(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim().toLowerCase()
  return SLUG_RE.test(trimmed) ? trimmed : null
}

export function filterAndRankBuoyCatalog(
  entries: readonly BuoyRegistryEntry[],
  query: string,
  limit = 5,
): RankedBuoyApi[] {
  const capped = Math.max(1, Math.min(12, Math.floor(Number.isFinite(limit) ? limit : 5)))
  const tokens = tokenize(query)

  const scored = entries
    .filter((e) => e && typeof e.slug === "string" && typeof e.name === "string")
    .map((e) => {
      const hayHeader = `${e.slug} ${e.name}`.toLowerCase()
      const hayBody = `${e.description ?? ""} ${(e.capabilities ?? []).join(" ")} ${e.base_url ?? ""}`.toLowerCase()
      let score = tokens.length === 0 ? 1 : 0
      for (const tok of tokens) {
        if (hayHeader.includes(tok)) score += 3
        else if (hayBody.includes(tok)) score += 1
      }
      return {
        slug: e.slug,
        name: e.name,
        description: (e.description ?? "").slice(0, 240),
        baseUrl: e.base_url ?? "",
        perCallUsd:
          typeof e.cost?.per_call === "number" && Number.isFinite(e.cost.per_call) && e.cost.per_call >= 0
            ? e.cost.per_call
            : 0,
        freeTierCalls:
          typeof e.cost?.free_tier_calls === "number" && Number.isFinite(e.cost.free_tier_calls)
            ? e.cost.free_tier_calls
            : null,
        endpointsCount:
          typeof e.endpoints_count === "number" && Number.isFinite(e.endpoints_count)
            ? e.endpoints_count
            : 0,
        capabilities: Array.isArray(e.capabilities) ? e.capabilities.slice(0, 6) : [],
        score,
      }
    })

  const matching = tokens.length > 0 ? scored.filter((item) => item.score > 0) : scored
  const pool = matching.length > 0 ? matching : scored
  return pool
    .sort((a, b) => b.score - a.score || a.perCallUsd - b.perCallUsd || a.name.localeCompare(b.name))
    .slice(0, capped)
}

/**
 * Extracts probed USDC price from Buoy endpoint description strings like:
 * "Probed live 2026-10-03 · 2.0 USDC/call · x402 v2 · eip155:8453 ..."
 */
export function parseEndpointPriceUsdc(
  endpointDescription: string | null | undefined,
  fallbackUsdc = 0,
): number {
  if (typeof endpointDescription === "string") {
    const m = endpointDescription.match(/(\d+(?:\.\d+)?)\s*USDC\s*\/\s*call/i)
    if (m) {
      const parsed = Number(m[1])
      if (Number.isFinite(parsed) && parsed >= 0) return parsed
    }
  }
  return Number.isFinite(fallbackUsdc) && fallbackUsdc >= 0 ? fallbackUsdc : 0
}

export function evaluateBuoyCallBudget(params: {
  priceUsdc: number
  remainingBudgetCents: number
}): { allowed: boolean; priceCents: number; reason?: string } {
  const safePrice = Number.isFinite(params.priceUsdc) && params.priceUsdc > 0 ? params.priceUsdc : 0
  const priceCents = Math.ceil(safePrice * 100)
  const remaining = Number.isFinite(params.remainingBudgetCents)
    ? Math.max(0, Math.floor(params.remainingBudgetCents))
    : 0

  if (priceCents > remaining) {
    return {
      allowed: false,
      priceCents,
      reason: `Endpoint costs $${safePrice.toFixed(2)} USDC (${priceCents}c), which exceeds this specialist's remaining budget of $${(remaining / 100).toFixed(2)} (${remaining}c).`,
    }
  }
  return { allowed: true, priceCents }
}

export function resolveBuoyTargetUrl(params: {
  catalogOrigin?: string
  slug: string
  baseUrl: string
  proxyEnabled?: boolean
  path: string
  queryParams?: Record<string, string | number | boolean>
}): { ok: true; url: string; viaProxy: boolean } | { ok: false; error: string } {
  const slug = normalizeBuoySlug(params.slug)
  if (!slug) return { ok: false, error: "invalid_slug" }

  const rawPath = typeof params.path === "string" ? params.path.trim() : ""
  if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("..")) {
    return { ok: false, error: "invalid_endpoint_path" }
  }

  const origin = (params.catalogOrigin ?? DEFAULT_BUOY_CATALOG_ORIGIN).replace(/\/+$/, "")
  const base = params.proxyEnabled
    ? `${origin}/x/${slug}`
    : (params.baseUrl ?? "").trim().replace(/\/+$/, "")

  if (!base.startsWith("https://")) {
    return { ok: false, error: "invalid_listing_base_url" }
  }

  let built: URL
  try {
    built = new URL(`${base}${rawPath}`)
  } catch {
    return { ok: false, error: "malformed_target_url" }
  }

  if (params.queryParams && typeof params.queryParams === "object") {
    for (const [k, v] of Object.entries(params.queryParams)) {
      if (!k || v === undefined || v === null) continue
      built.searchParams.set(k.slice(0, 64), String(v).slice(0, 240))
    }
  }

  return { ok: true, url: built.toString(), viaProxy: Boolean(params.proxyEnabled) }
}

function normalizeAtomicUsdc(raw: unknown): { amountRaw: string | null; amountUsdc: number | null } {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return { amountRaw: String(raw), amountUsdc: raw }
  }
  if (typeof raw === "string" && raw.trim()) {
    const s = raw.trim()
    const num = Number(s)
    if (!Number.isFinite(num) || num < 0) return { amountRaw: s, amountUsdc: null }
    // x402 atomic USDC amounts on 6-decimal mints (e.g. "10000" = $0.01 USDC, "2000000" = $2.00 USDC)
    if (/^\d+$/.test(s) && num >= 1_000) {
      return { amountRaw: s, amountUsdc: Math.round((num / 1_000_000) * 1_000_000) / 1_000_000 }
    }
    return { amountRaw: s, amountUsdc: num }
  }
  return { amountRaw: null, amountUsdc: null }
}

function extractFirstAccept(parsed: unknown): DecodedX402Challenge | null {
  if (!parsed || typeof parsed !== "object") return null
  const root = parsed as Record<string, unknown>
  const x402Obj = root.x402 && typeof root.x402 === "object" ? (root.x402 as Record<string, unknown>) : root
  const accepts = Array.isArray(x402Obj.accepts) ? x402Obj.accepts : []
  const first = accepts[0]
  if (!first || typeof first !== "object") return null
  const a = first as Record<string, unknown>
  const amt = normalizeAtomicUsdc(a.maxAmountRequired ?? a.amount ?? a.price)
  return {
    scheme: typeof a.scheme === "string" ? a.scheme : null,
    network: typeof a.network === "string" ? a.network : null,
    amountRaw: amt.amountRaw,
    amountUsdc: amt.amountUsdc,
    payTo: typeof a.payTo === "string" ? a.payTo : typeof a.recipient === "string" ? a.recipient : null,
    asset: typeof a.asset === "string" ? a.asset : null,
    description: typeof a.description === "string" ? a.description.slice(0, 200) : null,
  }
}

export function decodeX402Challenge(input: {
  paymentRequiredHeader?: string | null
  bodyText?: string | null
}): DecodedX402Challenge | null {
  const hdr = typeof input.paymentRequiredHeader === "string" ? input.paymentRequiredHeader.trim() : ""
  if (hdr) {
    try {
      const decoded = Buffer.from(hdr, "base64").toString("utf8")
      const fromHdr = extractFirstAccept(JSON.parse(decoded))
      if (fromHdr) return fromHdr
    } catch {
      // Fall through to JSON body inspection.
    }
  }

  const body = typeof input.bodyText === "string" ? input.bodyText.trim() : ""
  if (body.startsWith("{")) {
    try {
      const fromBody = extractFirstAccept(JSON.parse(body))
      if (fromBody) return fromBody
    } catch {
      return null
    }
  }
  return null
}
