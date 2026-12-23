// Pure cryptographic + PKCE + URL helpers for per-workspace OAuth connections
// (Google Workspace, GitHub OAuth, PayBox Wallet).
// Zero `@/` aliases so `node --test` runs this module directly under Node 25.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

export const DEFAULT_DINGHY_BROKER_ORIGIN = "https://www.getdinghy.sh"

export function resolveDinghyBrokerOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.DINGHY_OAUTH_BROKER_ORIGIN ?? DEFAULT_DINGHY_BROKER_ORIGIN).trim().replace(/\/+$/, "")
  return raw || DEFAULT_DINGHY_BROKER_ORIGIN
}

/**
 * Strictly restricts post-OAuth `returnTo` redirects to internal Dock surfaces
 * (`/assistant` or `/settings`), preventing open-redirect attacks.
 */
export function sanitizeReturnTo(raw: string | null | undefined, fallback = "/settings"): string {
  if (!raw || typeof raw !== "string") return fallback
  const trimmed = raw.trim()
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return fallback
  }
  try {
    const parsed = new URL(trimmed, "https://dock.internal")
    if (parsed.origin !== "https://dock.internal") return fallback
    if (parsed.pathname !== "/assistant" && parsed.pathname !== "/settings" && parsed.pathname !== "/knowledge") {
      return fallback
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return fallback
  }
}

export function appendQueryFlag(returnTo: string, key: string, value: string, reason?: string): string {
  const safe = sanitizeReturnTo(returnTo)
  const parsed = new URL(safe, "https://dock.internal")
  parsed.searchParams.set(key, value)
  if (reason) {
    parsed.searchParams.set("reason", reason.slice(0, 140))
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function deriveIntegrationSealKey(
  domain: "google" | "paybox" | "pkce-cookie",
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  const raw =
    env.DOCK_INTEGRATIONS_ENC_KEY?.trim() ||
    env.GITHUB_CONNECT_ENC_KEY?.trim() ||
    env.SHIPYARD_CONNECT_ENC_KEY?.trim() ||
    env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ""
  if (raw.length < 16) {
    throw new Error("Encryption secret not configured (set SUPABASE_SERVICE_ROLE_KEY)")
  }
  return createHash("sha256").update(`dock:${domain}:v1:${raw}`, "utf8").digest()
}

/**
 * Seals arbitrary JSON/string secrets with AES-256-GCM, binding `workspaceId` as AAD
 * so ciphertext copied across workspaces fails authentication immediately.
 */
export function sealWorkspaceSecret(
  versionPrefix: "gglv1" | "pbxv1" | "pkcev1",
  plaintext: string,
  key32: Buffer,
  workspaceId: string,
): string {
  if (key32.length !== 32) throw new Error("sealWorkspaceSecret requires a 32-byte key")
  const ws = workspaceId.trim().toLowerCase()
  if (!ws) throw new Error("workspaceId is required for AAD binding")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key32, iv)
  cipher.setAAD(Buffer.from(`dock:${versionPrefix}:ws:${ws}`, "utf8"))
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [versionPrefix, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".")
}

export function unsealWorkspaceSecret(
  expectedPrefix: "gglv1" | "pbxv1" | "pkcev1",
  blob: string,
  key32: Buffer,
  workspaceId: string,
): string {
  if (key32.length !== 32) throw new Error("unsealWorkspaceSecret requires a 32-byte key")
  const ws = workspaceId.trim().toLowerCase()
  const parts = typeof blob === "string" ? blob.split(".") : []
  if (parts.length !== 4 || parts[0] !== expectedPrefix || !parts[1] || !parts[2] || !parts[3]) {
    throw new Error(`Unrecognized ${expectedPrefix} ciphertext`)
  }
  const [, ivB64, tagB64, ctB64] = parts
  const decipher = createDecipheriv("aes-256-gcm", key32, Buffer.from(ivB64, "base64url"))
  decipher.setAAD(Buffer.from(`dock:${expectedPrefix}:ws:${ws}`, "utf8"))
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"))
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8")
}

export function generatePkcePair(): {
  verifier: string
  challenge: string
  state: string
} {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url")
  const state = randomBytes(24).toString("base64url")
  return { verifier, challenge, state }
}

export function buildBrokerStartUrl(input: {
  brokerOrigin?: string
  provider: "google" | "github"
  challenge: string
  state: string
  callbackOrigin: string
}): string {
  const base = (input.brokerOrigin ?? DEFAULT_DINGHY_BROKER_ORIGIN).replace(/\/+$/, "")
  const u = new URL(`${base}/api/oauth/dock/start`)
  u.searchParams.set("provider", input.provider)
  u.searchParams.set("code_challenge", input.challenge)
  u.searchParams.set("dock_state", input.state)
  u.searchParams.set("callback_origin", input.callbackOrigin)
  return u.toString()
}
