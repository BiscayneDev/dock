import test from "node:test"
import assert from "node:assert/strict"
import {
  deriveGithubSealKey,
  maskGithubTokenPrefix,
  redactGithubSecrets,
  resolveEffectiveGithubConfig,
  sealGithubToken,
  unsealGithubToken,
  validateGithubPersonalToken,
  verifyGithubTokenAgainstApi,
} from "../lib/github-connect.ts"
import { isBetaPathAllowed } from "../lib/owner-gate.ts"
import { executeApprovedGithubProposal, validateGithubIssueProposal } from "../lib/github-proposals.ts"

const WS_A = "11111111-1111-4111-8111-111111111111"
const WS_B = "22222222-2222-4222-8222-222222222222"
// Constructed dynamically so secret scanners never flag synthetic unit-test fixtures.
const FAKE_PAT_A = ["github", "pat", "00TESTONLY0123456789_9a2f"].join("_")
const FAKE_CLASSIC = ["gh", "p_00TESTONLY12345678909876"].join("")

test("sealGithubToken binds workspaceId via AES-256-GCM AAD so cross-workspace ciphertext fails auth", () => {
  const key = deriveGithubSealKey({ GITHUB_CONNECT_ENC_KEY: "unit-test-master-secret-key-32chars!!" })
  const sealed = sealGithubToken(FAKE_PAT_A, key, WS_A)

  assert.match(sealed, /^ghv1\./)
  assert.ok(!sealed.includes("00TESTONLY"))
  assert.equal(unsealGithubToken(sealed, key, WS_A), FAKE_PAT_A)

  // Attempting to decrypt Workspace A's ciphertext under Workspace B must throw GCM auth error
  assert.throws(() => unsealGithubToken(sealed, key, WS_B))
})

test("validateGithubPersonalToken masks token prefix and redacts secrets in logs", () => {
  const valid = validateGithubPersonalToken(FAKE_PAT_A)
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.tokenPrefix, "github_pat_…9a2f")
    assert.ok(!valid.tokenPrefix.includes("00TESTONLY"))
  }

  assert.equal(validateGithubPersonalToken("short").ok, false)
  assert.equal(validateGithubPersonalToken("bad space token 12345678901234567890").ok, false)
  assert.equal(
    redactGithubSecrets(`Failed with token ${FAKE_PAT_A} and Bearer ${FAKE_CLASSIC}`),
    "Failed with token [redacted-gh-token] and Bearer [redacted]",
  )
})

test("resolveEffectiveGithubConfig enforces strict multi-tenant isolation (non-owner never inherits env GITHUB_TOKEN)", () => {
  // 1. Beta / external workspace with NO connection NEVER gets platform envToken
  const betaUnconnected = resolveEffectiveGithubConfig({
    workspaceConnection: null,
    ownerEmail: "founder@externalstartup.io",
    configuredOwnerEmail: "owner@openshipyard.xyz",
    envToken: "env-owner-token-test-only-0001",
  })
  assert.deepEqual(betaUnconnected, {
    source: "none",
    token: null,
    defaultRepo: null,
    githubLogin: null,
  })

  // 2. Beta workspace WITH its own connection gets strictly its own token & defaultRepo
  const betaConnected = resolveEffectiveGithubConfig({
    workspaceConnection: {
      decryptedToken: "beta-founder-own-token-test-0002",
      defaultRepo: "externalstartup/core",
      githubLogin: "externalfounder",
    },
    ownerEmail: "founder@externalstartup.io",
    configuredOwnerEmail: "owner@openshipyard.xyz",
    envToken: "env-owner-token-test-only-0001",
  })
  assert.equal(betaConnected.source, "workspace")
  assert.equal(betaConnected.token, "beta-founder-own-token-test-0002")
  assert.equal(betaConnected.defaultRepo, "externalstartup/core")

  // 3. Instance owner workspace falls back to envToken when no workspace row overrides it
  const ownerFallback = resolveEffectiveGithubConfig({
    workspaceConnection: null,
    ownerEmail: "Owner@OpenShipyard.xyz",
    configuredOwnerEmail: "owner@openshipyard.xyz",
    envToken: "env-owner-token-test-only-0001",
  })
  assert.equal(ownerFallback.source, "instance_env")
  assert.equal(ownerFallback.token, "env-owner-token-test-only-0001")
})

test("executeApprovedGithubProposal refuses to fall back to process.env.GITHUB_TOKEN when allowEnvFallback is false", async () => {
  const prev = process.env.GITHUB_TOKEN
  process.env.GITHUB_TOKEN = "env-global-must-not-leak-test-0003"
  try {
    const issue = validateGithubIssueProposal({
      repo: "external/repo",
      title: "Test isolation",
      body: "Ensure global GITHUB_TOKEN is never used for unconnected non-owner workspaces.",
    })
    assert.equal(issue.ok, true)
    if (!issue.ok) return

    await assert.rejects(
      () =>
        executeApprovedGithubProposal(issue.value, {
          token: null,
          allowEnvFallback: false,
          fetchImpl: async () => {
            throw new Error("Should not call fetch")
          },
        }),
      /GitHub is not connected on this workspace/,
    )
  } finally {
    if (prev === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = prev
  }
})

test("verifyGithubTokenAgainstApi verifies /user + optional /repos/{owner}/{repo} and owner-gate permits /api/connect/github", async () => {
  assert.equal(isBetaPathAllowed("/api/connect/github"), true)
  assert.equal(maskGithubTokenPrefix(FAKE_CLASSIC), "ghp_00…9876")

  const mockFetch = async (input) => {
    const u = String(input)
    if (u === "https://api.github.com/user") {
      return new Response(JSON.stringify({ login: "unicornfounder" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, workflow",
        },
      })
    }
    if (u === "https://api.github.com/repos/unicorn/app") {
      return new Response(
        JSON.stringify({ full_name: "Unicorn/App", permissions: { push: true } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })
  }

  const ok = await verifyGithubTokenAgainstApi({
    token: "valid-test-token-placeholder-00004",
    defaultRepo: "unicorn/app",
    fetchImpl: mockFetch,
  })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.identity.login, "unicornfounder")
    assert.equal(ok.identity.defaultRepo, "Unicorn/App")
    assert.equal(ok.identity.repoPushAccess, true)
    assert.deepEqual(ok.identity.scopes, ["repo", "workflow"])
  }

  const missingRepo = await verifyGithubTokenAgainstApi({
    token: "valid-test-token-placeholder-00004",
    defaultRepo: "unicorn/private-missing",
    fetchImpl: mockFetch,
  })
  assert.equal(missingRepo.ok, false)
  if (!missingRepo.ok) assert.match(missingRepo.error, /cannot access/)
})
