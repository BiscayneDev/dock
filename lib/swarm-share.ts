import { randomBytes, timingSafeEqual } from "node:crypto"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NONCE_HEX_RE = /^[0-9a-f]{24}$/i
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{38}$/
export const PUBLIC_SHARE_PATH_RE = /^\/s\/[A-Za-z0-9_-]{38}$/

export interface ShareEventLike {
  kind: string
  createdAt: string
  data?: Record<string, unknown> | null
}

export function mintShareNonceHex(): string {
  return randomBytes(12).toString("hex")
}

export function encodeShareToken(briefId: string, nonceHex: string): string {
  const trimmedId = briefId.trim().toLowerCase()
  const trimmedNonce = nonceHex.trim().toLowerCase()
  if (!UUID_RE.test(trimmedId)) {
    throw new Error("Invalid brief UUID for share token")
  }
  if (!NONCE_HEX_RE.test(trimmedNonce)) {
    throw new Error("Invalid 12-byte share nonce")
  }
  const uuidBytes = Buffer.from(trimmedId.replace(/-/g, ""), "hex")
  const nonceBytes = Buffer.from(trimmedNonce, "hex")
  return Buffer.concat([uuidBytes, nonceBytes]).toString("base64url")
}

export function decodeShareToken(
  token: string,
): { briefId: string; nonceHex: string } | null {
  if (typeof token !== "string" || !SHARE_TOKEN_RE.test(token)) {
    return null
  }
  let raw: Buffer
  try {
    raw = Buffer.from(token, "base64url")
  } catch {
    return null
  }
  if (raw.length !== 28) {
    return null
  }
  const hex = raw.subarray(0, 16).toString("hex")
  const briefId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  const nonceHex = raw.subarray(16, 28).toString("hex")
  if (!UUID_RE.test(briefId) || !NONCE_HEX_RE.test(nonceHex)) {
    return null
  }
  // Reject non-canonical base64url encodings (spare trailing bits != 0).
  if (encodeShareToken(briefId, nonceHex) !== token) {
    return null
  }
  return { briefId, nonceHex }
}

export function verifyShareNonce(expectedHex: string, providedHex: string): boolean {
  if (!NONCE_HEX_RE.test(expectedHex) || !NONCE_HEX_RE.test(providedHex)) {
    return false
  }
  const a = Buffer.from(expectedHex.toLowerCase(), "hex")
  const b = Buffer.from(providedHex.toLowerCase(), "hex")
  if (a.length !== 12 || b.length !== 12) return false
  return timingSafeEqual(a, b)
}

function unwrapDetail(data: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!data || typeof data !== "object") return {}
  if (data.detail && typeof data.detail === "object" && !Array.isArray(data.detail)) {
    return data.detail as Record<string, unknown>
  }
  return data
}

export function resolveActiveShareNonce(
  events: ShareEventLike[],
  briefId: string,
): string | null {
  const normalizedBriefId = briefId.trim().toLowerCase()
  const matching = events
    .filter((ev) => ev.kind === "swarm_share")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  let activeNonce: string | null = null
  for (const ev of matching) {
    const detail = unwrapDetail(ev.data)
    const eventBriefId =
      typeof detail.briefId === "string" ? detail.briefId.trim().toLowerCase() : ""
    if (eventBriefId && eventBriefId !== normalizedBriefId) continue
    if (detail.active === false) {
      activeNonce = null
      continue
    }
    const nonce = typeof detail.nonce === "string" ? detail.nonce.trim().toLowerCase() : ""
    if (detail.active === true && NONCE_HEX_RE.test(nonce)) {
      activeNonce = nonce
    }
  }
  return activeNonce
}
