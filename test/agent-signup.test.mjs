import { test } from "node:test"
import assert from "node:assert/strict"
import {
  AGENT_SIGNUP_INPUT_SCHEMA,
  AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR,
  AUTONOMOUS_IP_LIMIT_PER_HOUR,
  buildAgentOnboardingManifest,
  buildRateLimitHeaders,
  buildSyntheticAgentOwnerEmail,
  checkAgentSignupRateLimit,
  evaluateDurableAutonomousRateLimit,
  normalizeSignupDisplayName,
  normalizeSignupScopes,
  validateAgentSignupInput,
} from "../lib/agent-signup.ts"
import {
  renderAgentsMarkdown,
  renderLlmsTxt,
} from "../lib/agent-onboarding-doc.ts"
import { findTool } from "../lib/mcp-protocol.ts"

test("validateAgentSignupInput accepts empty {} with clean defaults and read+file_run scopes", () => {
  const res = validateAgentSignupInput({})
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.value.displayName, "External Agent")
  assert.equal(res.value.client, "external-agent")
  assert.deepEqual(res.value.scopes, ["read", "file_run"])
  assert.equal(res.value.claimEmail, null)
})

test("validateAgentSignupInput normalizes names, strips emoji, and rejects malformed bodies", () => {
  const ok = validateAgentSignupInput({
    name: "  🚀 Hermes Builder  ",
    client: "Hermes CLI",
    role: "Autonomous Chief Engineer",
    scopes: ["file_run", "SUPERUSER"],
    claimEmail: "founder@example.com",
    capabilities: ["code", "mcp", "code"],
  })
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  assert.equal(ok.value.displayName, "Hermes Builder")
  assert.equal(ok.value.client, "hermes-cli")
  // Always retains "read" and never widens unknown scopes
  assert.deepEqual(ok.value.scopes, ["read", "file_run"])
  assert.equal(ok.value.claimEmail, "founder@example.com")
  assert.deepEqual(ok.value.capabilities, ["code", "mcp"])

  // Reserved names get disambiguated safely within <=24 chars
  assert.equal(normalizeSignupDisplayName("Dock"), "Dock Agent")
  assert.equal(normalizeSignupDisplayName("99-bot"), "Agent 99-bot")
  assert.deepEqual(normalizeSignupScopes(["read"]), ["read"])

  // Array body orsynthetic claimEmail rejected
  assert.equal(validateAgentSignupInput(["bad"]).ok, false)
  assert.equal(
    validateAgentSignupInput({ claimEmail: "spoof@agents.dock.local" }).ok,
    false,
  )
})

test("buildSyntheticAgentOwnerEmail produces isolated @agents.dock.local addresses", () => {
  const email = buildSyntheticAgentOwnerEmail("hermes", "a1b2c3d4e5f6")
  assert.equal(email, "agent+hermes-a1b2c3d4e5f6@agents.dock.local")
  assert.ok(email.endsWith("@agents.dock.local"))
})

test("checkAgentSignupRateLimit enforces sliding window per IP", () => {
  const buckets = new Map()
  const t0 = 1_700_000_000_000
  for (let i = 0; i < 3; i++) {
    const r = checkAgentSignupRateLimit(buckets, "203.0.113.9", t0 + i * 1000, {
      windowMs: 60_000,
      maxPerWindow: 3,
    })
    assert.equal(r.allowed, true)
  }
  const blocked = checkAgentSignupRateLimit(buckets, "203.0.113.9", t0 + 5_000, {
    windowMs: 60_000,
    maxPerWindow: 3,
  })
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSeconds >= 50)

  // Different IP unaffected
  const otherIp = checkAgentSignupRateLimit(buckets, "198.51.100.4", t0 + 5_000, {
    windowMs: 60_000,
    maxPerWindow: 3,
  })
  assert.equal(otherIp.allowed, true)

  // Window expiry re-opens quota
  const expired = checkAgentSignupRateLimit(buckets, "203.0.113.9", t0 + 61_000, {
    windowMs: 60_000,
    maxPerWindow: 3,
  })
  assert.equal(expired.allowed, true)
})

test("buildAgentOnboardingManifest & /agents.md & /llms.txt expose complete discovery contract", () => {
  const manifest = buildAgentOnboardingManifest({
    origin: "https://dock-harness.vercel.app/",
    signupMode: "autonomous",
    workspaceId: "ws_123",
    creatorUserId: "user_456",
    agent: {
      id: "ag_789",
      runtimeKey: "hermes",
      displayName: "Hermes",
      role: "Autonomous Engineer",
      monogram: "HM",
    },
    tokenId: "tok_abc",
    scopes: ["read", "file_run"],
    allowedTools: ["dock_today", "dock_list_agents", "dock_file_run"],
  })

  assert.equal(manifest.permissionModel.rule, "creator_inheritance")
  assert.equal(manifest.endpoints.mcp.url, "https://dock-harness.vercel.app/api/mcp")
  assert.equal(manifest.endpoints.me.url, "https://dock-harness.vercel.app/api/agents/me")
  assert.equal(manifest.docs.agentsMd, "https://dock-harness.vercel.app/agents.md")
  assert.equal(manifest.docs.llmsTxt, "https://dock-harness.vercel.app/llms.txt")
  assert.equal(manifest.quickstart.fileRunMcpCall.body.params.arguments.agentKey, "hermes")
  assert.ok(AGENT_SIGNUP_INPUT_SCHEMA.properties.name)

  // MCP dock_file_run makes agentKey optional (defaults to caller's registered identity)
  const fileRunDef = findTool("dock_file_run")
  assert.ok(fileRunDef)
  assert.deepEqual(fileRunDef.inputSchema.required, ["prompt"])

  const md = renderAgentsMarkdown("https://dock-harness.vercel.app")
  assert.ok(md.includes("POST /api/agents/signup"))
  assert.ok(md.includes("/api/agents/me"))
  assert.ok(md.includes("/api/mcp"))
  assert.ok(md.includes("Creator Permission Inheritance"))

  const llms = renderLlmsTxt("https://dock-harness.vercel.app")
  assert.ok(llms.includes("https://dock-harness.vercel.app/agents.md"))
  assert.ok(llms.includes("https://dock-harness.vercel.app/api/agents/signup"))
})

test("evaluateDurableAutonomousRateLimit enforces durable 5/hr per-IP, 60/hr global, and emits RateLimit-* headers", () => {
  assert.equal(AUTONOMOUS_IP_LIMIT_PER_HOUR, 5)
  assert.equal(AUTONOMOUS_GLOBAL_LIMIT_PER_HOUR, 60)
  const now = 1_750_000_000_000

  // 4 prior signups from same IP -> 5th allowed with remaining=0
  const fourRows = Array.from({ length: 4 }, (_, i) => ({
    ipHash: "ip_hash_alpha",
    createdAtMs: now - (40 - i) * 60_000,
  }))
  const fifth = evaluateDurableAutonomousRateLimit({
    recentAutonomousRows: fourRows,
    callerIpHash: "ip_hash_alpha",
    nowMs: now,
  })
  assert.equal(fifth.allowed, true)
  assert.equal(fifth.remaining, 0)
  const h201 = buildRateLimitHeaders(fifth)
  assert.equal(h201["RateLimit-Limit"], "5")
  assert.equal(h201["RateLimit-Remaining"], "0")
  assert.equal(h201["X-RateLimit-Limit"], "5")
  assert.equal(h201["Retry-After"], undefined)

  // 5 prior signups from same IP -> 6th rejected with 429 ip_limit + Retry-After
  const fiveRows = [...fourRows, { ipHash: "ip_hash_alpha", createdAtMs: now - 10_000 }]
  const sixth = evaluateDurableAutonomousRateLimit({
    recentAutonomousRows: fiveRows,
    callerIpHash: "ip_hash_alpha",
    nowMs: now,
  })
  assert.equal(sixth.allowed, false)
  assert.equal(sixth.reason, "ip_limit")
  const h429 = buildRateLimitHeaders(sixth)
  assert.ok(Number(h429["Retry-After"]) > 0)

  // Different IP is still allowed
  const otherIp = evaluateDurableAutonomousRateLimit({
    recentAutonomousRows: fiveRows,
    callerIpHash: "ip_hash_beta",
    nowMs: now,
  })
  assert.equal(otherIp.allowed, true)

  // Global cap (60 across distinct IPs) rejects with global_limit
  const sixtyGlobal = Array.from({ length: 60 }, (_, i) => ({
    ipHash: `ip_${i}`,
    createdAtMs: now - 30_000,
  }))
  const globalBlocked = evaluateDurableAutonomousRateLimit({
    recentAutonomousRows: sixtyGlobal,
    callerIpHash: "ip_brand_new",
    nowMs: now,
  })
  assert.equal(globalBlocked.allowed, false)
  assert.equal(globalBlocked.reason, "global_limit")
})
