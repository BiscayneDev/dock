import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import {
  appendQueryFlag,
  buildBrokerStartUrl,
  deriveIntegrationSealKey,
  generatePkcePair,
  sanitizeReturnTo,
  sealWorkspaceSecret,
  unsealWorkspaceSecret,
} from "../lib/oauth-pkce.ts"
import { isBetaPathAllowed } from "../lib/owner-gate.ts"
import { CHIEF_EXECUTIVE_TOOLS_PROMPT } from "../lib/chief-chat-tools-pure.ts"

test("sanitizeReturnTo allows assistant, settings and knowledge and blocks open redirects", () => {
  assert.equal(sanitizeReturnTo("/knowledge?welcome=1"), "/knowledge?welcome=1")
  assert.equal(sanitizeReturnTo("/assistant"), "/assistant")
  assert.equal(sanitizeReturnTo("/settings?tab=connections"), "/settings?tab=connections")
  assert.equal(sanitizeReturnTo("//evil.example.com"), "/settings")
  assert.equal(sanitizeReturnTo("https://evil.example.com/assistant"), "/settings")
  assert.equal(sanitizeReturnTo("/api/invites"), "/settings")
  assert.equal(appendQueryFlag("/assistant", "google", "connected"), "/assistant?google=connected")
})

test("sealWorkspaceSecret enforces AES-256-GCM workspace AAD isolation across gglv1, pbxv1, pkcev1", () => {
  const env = { SUPABASE_SERVICE_ROLE_KEY: randomBytes(32).toString("hex") }
  const gKey = deriveIntegrationSealKey("google", env)
  const pKey = deriveIntegrationSealKey("paybox", env)

  const wsA = "11111111-1111-1111-1111-111111111111"
  const wsB = "22222222-2222-2222-2222-222222222222"

  const googleBlob = sealWorkspaceSecret(
    "gglv1",
    JSON.stringify({ accessToken: "ya29.live", refreshTicket: "rt_sealed" }),
    gKey,
    wsA,
  )
  assert.ok(googleBlob.startsWith("gglv1."))
  assert.deepEqual(JSON.parse(unsealWorkspaceSecret("gglv1", googleBlob, gKey, wsA)), {
    accessToken: "ya29.live",
    refreshTicket: "rt_sealed",
  })

  // Cross-workspace AAD mismatch MUST throw
  assert.throws(() => unsealWorkspaceSecret("gglv1", googleBlob, gKey, wsB))
  // Wrong domain key or version prefix MUST throw
  assert.throws(() => unsealWorkspaceSecret("gglv1", googleBlob, pKey, wsA))
  assert.throws(() => unsealWorkspaceSecret("pbxv1", googleBlob, gKey, wsA))
})

test("generatePkcePair and buildBrokerStartUrl produce valid RFC-7636 S256 broker URLs", () => {
  const { verifier, challenge, state } = generatePkcePair()
  assert.equal(challenge, createHash("sha256").update(verifier, "utf8").digest("base64url"))
  const url = new URL(
    buildBrokerStartUrl({
      provider: "google",
      challenge,
      state,
      callbackOrigin: "https://dock-harness.vercel.app",
    }),
  )
  assert.equal(url.origin, "https://www.getdinghy.sh")
  assert.equal(url.pathname, "/api/oauth/dock/start")
  assert.equal(url.searchParams.get("provider"), "google")
  assert.equal(url.searchParams.get("code_challenge"), challenge)
  assert.equal(url.searchParams.get("dock_state"), state)
})

test("beta allowlist and Chief prompt expose Google, GitHub, PayBox, and Shipyard integrations", () => {
  for (const p of [
    "/api/connect/google",
    "/api/connect/google/start",
    "/api/connect/google/callback",
    "/api/connect/github/start",
    "/api/connect/github/callback",
    "/api/connect/shipyard/start",
    "/api/paybox/connect",
    "/api/paybox/status",
    "/api/settings/status",
  ]) {
    assert.equal(isBetaPathAllowed(p), true, `Expected ${p} to be allowed for beta users`)
  }
  assert.ok(CHIEF_EXECUTIVE_TOOLS_PROMPT.includes("`google_calendar_events`"))
  assert.ok(CHIEF_EXECUTIVE_TOOLS_PROMPT.includes("`gmail_search`"))
  assert.ok(CHIEF_EXECUTIVE_TOOLS_PROMPT.includes("`github_activity`"))
})
