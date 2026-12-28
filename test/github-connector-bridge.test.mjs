import { draftFixture } from "./github-draft-fixture.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import {
  computeGithubProposalHash,
  validateGithubPrProposal,
} from "../lib/github-proposals.ts"
import {
  closeMirroredDinghyApprovals,
  decideGithubConnectorApproval,
  relayGithubProposalToDinghy,
} from "../lib/github-connector-bridge.ts"
import { verifyDockSignature } from "./fixtures/dinghy-hmac.mjs"

function createMemoryBridgeStore() {
  const connections = new Map()
  const connectorApprovals = new Map()
  const decisions = new Map()
  const proposalsByDecision = new Map()
  const verdicts = []
  let seq = 0

  return {
    connections,
    connectorApprovals,
    decisions,
    proposalsByDecision,
    verdicts,
    adapter: {
      async findLiveConnection(workspaceId) {
        for (const c of connections.values()) {
          if (c.workspaceId === workspaceId && !c.revokedAt) return c
        }
        return null
      },
      async insertConnectorApproval(input) {
        seq += 1
        const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`
        connectorApprovals.set(id, {
          id,
          workspaceId: input.workspaceId,
          ownerId: input.ownerId,
          connectionId: input.connectionId,
          runId: input.runId,
          action: input.action,
          label: input.label,
          detailsHash: input.detailsHash,
          status: "pending",
          expiresAt: input.expiresAt,
        })
        return { id }
      },
      async loadConnectorApproval(approvalId, connectionId) {
        const row = connectorApprovals.get(approvalId)
        if (!row || row.connectionId !== connectionId) return null
        return { ...row }
      },
      async loadDecision(decisionId, workspaceId) {
        const d = decisions.get(decisionId)
        if (!d || d.workspaceId !== workspaceId) return null
        return { ...d }
      },
      async loadProposalForDecision(decision) {
        const p = proposalsByDecision.get(decision.id)
        if (!p) return null
        return { proposal: p, currentHash: computeGithubProposalHash(p) }
      },
      async claimPendingDecision({ decisionId, nextStatus, actorId, decidedAt }) {
        const d = decisions.get(decisionId)
        if (!d || d.status !== "pending") return false
        d.status = nextStatus
        d.decidedBy = actorId
        d.decidedAt = decidedAt
        return true
      },
      async rollbackDecisionToPending(decisionId) {
        const d = decisions.get(decisionId)
        if (d) {
          d.status = "pending"
          d.decidedBy = null
          d.decidedAt = null
        }
      },
      async recordVerdictAndArtifact(params) {
        verdicts.push(params)
      },
      async updateConnectorApprovalStatus({ approvalId, status }) {
        const row = connectorApprovals.get(approvalId)
        if (row && row.status === "pending") row.status = status
      },
      async closePendingConnectorApprovalsForDecision({ workspaceId, decisionId, status }) {
        const closed = []
        for (const row of connectorApprovals.values()) {
          if (
            row.workspaceId === workspaceId &&
            row.status === "pending" &&
            row.action?.kind === "github_proposal" &&
            row.action?.decisionId === decisionId
          ) {
            row.status = status
            const conn = connections.get(row.connectionId)
            if (conn && !conn.revokedAt) {
              closed.push({ approvalId: row.id, linkRef: conn.linkRef })
            }
          }
        }
        return closed
      },
    },
  }
}

test("relayGithubProposalToDinghy signs valid HMAC approval.requested webhook, and Y reply opens PR once while blocking double-execution", async () => {
  const store = createMemoryBridgeStore()
  const wsId = "ws-unicorn"
  const ownerId = "user-founder"
  const connId = "conn-1"
  const webhookSecret = "shared-hmac-secret-for-test-only"

  store.connections.set(connId, {
    id: connId,
    workspaceId: wsId,
    linkRef: "link_ref_abcdef0123456789",
    revokedAt: null,
  })

  const checked = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    baseBranch: "main", baseRepoId: 71, baseSha: "a".repeat(40),
    branchName: "dock/pro-seat-20",
    title: "feat(billing): bump Pro seat to $20",
    body: "Updates Pro seat pricing after benchmarking 9 AI dev tools.",
    files: [
      { path: "lib/billing.ts", content: "export const PRO_USD = 20;\n" },
    ],
  })
  assert.equal(checked.ok, true)
  if (!checked.ok) return

  const hash = computeGithubProposalHash(checked.value)
  const expiresAt = new Date(Date.now() + 600_000).toISOString()
  const decisionId = "0b1e8c52-6d0f-4c3a-9a51-3f2c4e9d7a10"

  store.decisions.set(decisionId, {
    id: decisionId,
    workspaceId: wsId,
    ownerId,
    status: "pending",
    artifactRef: "github:pr:BiscayneDev/dock#dock/pro-seat-20",
    artifactHash: hash,
    requestedByRun: "run-1",
    expiresAt,
  })
  store.proposalsByDecision.set(decisionId, checked.value)

  const webhookDeliveries = []
  const webhookFetch = async (url, init) => {
    const rawBody = String(init.body)
    const ts = init.headers["x-dinghy-timestamp"]
    const sig = init.headers["x-dinghy-signature"]
    assert.deepEqual(
      verifyDockSignature({
        secret: webhookSecret,
        timestamp: ts,
        signature: sig,
        rawBody,
        nowSeconds: Number(ts),
      }),
      { ok: true },
      "HMAC signature must pass Dinghy receiver verification",
    )
    webhookDeliveries.push(JSON.parse(rawBody))
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  const relayed = await relayGithubProposalToDinghy(
    store.adapter,
    {
      workspaceId: wsId,
      ownerId,
      runId: "run-1",
      decisionId,
      proposal: checked.value,
      artifactHash: hash,
      expiresAt,
    },
    {
      secret: webhookSecret,
      url: "https://www.getdinghy.sh/api/dock/webhook",
      webhookFetchImpl: webhookFetch,
    },
  )

  assert.equal(relayed.relayed, true)
  assert.ok(relayed.approvalId)
  assert.equal(webhookDeliveries.length, 1)
  assert.equal(webhookDeliveries[0].type, "approval.requested")
  assert.equal(webhookDeliveries[0].data.details_hash, hash)
  assert.match(webhookDeliveries[0].data.card_url, new RegExp(`/inbox\\?d=${decisionId}$`))
  assert.equal(webhookDeliveries[0].data.label, "Draft PR · BiscayneDev/dock")

  const approvalRow = await store.adapter.loadConnectorApproval(relayed.approvalId, connId)
  assert.ok(approvalRow)

  // 1. Stale/tampered hash must be refused with 422 BEFORE touching GitHub
  const ghCalls = []
  const tampered = await decideGithubConnectorApproval(
    store.adapter,
    {
      approval: approvalRow,
      decision: "approve",
      expectedDetailsHash: "0".repeat(64),
    },
    { githubToken: "gh-tok", githubFetchImpl: draftFixture(checked.value, "lost-pr", ghCalls) },
  )
  assert.equal(tampered.status, 422)
  assert.equal(ghCalls.length, 0, "GitHub API must not be called on hash mismatch")

  // Current approval hash, but the reviewed branch moved. Neither side should close.
  const stale = await decideGithubConnectorApproval(store.adapter, {
    approval: approvalRow, decision: "approve", expectedDetailsHash: hash,
  }, {
    githubToken: "fixture",
    githubFetchImpl: async (url, init) => {
      assert.equal(init.method ?? "GET", "GET")
      if (url.endsWith("/heads/main")) return Response.json({ object: { sha: "b".repeat(40) } })
      return Response.json({ id: 71, full_name: checked.value.repo, default_branch: "main" })
    },
  })
  assert.equal(stale.status, 422)
  assert.match(stale.body.error, /restage/i)
  assert.equal(store.decisions.get(decisionId).status, "pending")
  assert.equal(store.connectorApprovals.get(relayed.approvalId).status, "pending")

  // Race two taps with the same pending snapshot. A lost ref ACK must keep the claim.
  const isolated = createMemoryBridgeStore()
  isolated.decisions.set(decisionId, { ...store.decisions.get(decisionId) })
  isolated.proposalsByDecision.set(decisionId, checked.value)
  const writes = []
  const approve = () => decideGithubConnectorApproval(isolated.adapter, {
    approval: approvalRow, decision: "approve", expectedDetailsHash: hash,
  }, { githubToken: "fixture", githubFetchImpl: draftFixture(checked.value, "lost-ref", writes) })
  const race = await Promise.all([approve(), approve()])
  assert.ok(race.some(r => r.body.code === "github_outcome_unknown"))
  assert.equal((await approve()).status, 409)
  assert.equal(isolated.decisions.get(decisionId).status, "approved")
  assert.equal(writes.filter(c => c === "POST /git/refs").length, 1)
  assert.equal(writes.includes("POST /pulls"), false)

  // 2. Valid Y approval executes GitHub PR creation and returns live PR URL + summary_text
  const approved = await decideGithubConnectorApproval(
    store.adapter,
    {
      approval: approvalRow,
      decision: "approve",
      expectedDetailsHash: hash,
    },
    { githubToken: "gh-tok", githubFetchImpl: draftFixture(checked.value, "lost-pr", ghCalls) },
  )
  assert.equal(approved.status, 200)
  assert.equal(approved.body.artifact_url, "https://github.com/BiscayneDev/dock/pull/142")
  assert.equal(
    approved.body.summary_text,
    "Approved. Draft PR #142 opened in BiscayneDev/dock: https://github.com/BiscayneDev/dock/pull/142",
  )
  assert.equal(store.decisions.get(decisionId).status, "approved")
  assert.equal(store.connectorApprovals.get(relayed.approvalId).status, "approved")
  const callsAfterFirst = ghCalls.length
  assert.ok(callsAfterFirst >= 7)

  // 3. Second approval attempt (replay or web race) is blocked with 409 and 0 extra GitHub calls
  const freshApprovalView = await store.adapter.loadConnectorApproval(relayed.approvalId, connId)
  const replay = await decideGithubConnectorApproval(
    store.adapter,
    {
      approval: freshApprovalView,
      decision: "approve",
      expectedDetailsHash: hash,
    },
    { githubToken: "gh-tok", githubFetchImpl: draftFixture(checked.value, "lost-pr", ghCalls) },
  )
  assert.equal(replay.status, 409)
  assert.equal(ghCalls.length, callsAfterFirst, "No duplicate PR created")
})

test("closeMirroredDinghyApprovals emits approval.closed to Dinghy when owner decides in web /inbox", async () => {
  const store = createMemoryBridgeStore()
  const wsId = "ws-web"
  const connId = "conn-web"
  const secret = "shared-hmac-secret-2"

  store.connections.set(connId, {
    id: connId,
    workspaceId: wsId,
    linkRef: "link_ref_9876543210abcdef",
    revokedAt: null,
  })

  const checked = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    baseBranch: "main", baseRepoId: 71, baseSha: "a".repeat(40),
    branchName: "dock/readme-fix",
    title: "docs: clarify README",
    body: "Clarifies README setup steps for founders.",
    files: [{ path: "README.md", content: "# Dock\n" }],
  })
  assert.equal(checked.ok, true)
  if (!checked.ok) return

  const relayed = await relayGithubProposalToDinghy(
    store.adapter,
    {
      workspaceId: wsId,
      ownerId: "u-1",
      runId: "r-2",
      decisionId: "dec-web-1",
      proposal: checked.value,
      artifactHash: computeGithubProposalHash(checked.value),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    {
      secret,
      url: "https://www.getdinghy.sh/api/dock/webhook",
      webhookFetchImpl: async () => new Response("{}", { status: 200 }),
    },
  )

  const events = []
  const count = await closeMirroredDinghyApprovals(
    store.adapter,
    {
      workspaceId: wsId,
      decisionId: "dec-web-1",
      status: "approved",
      decidedAt: new Date().toISOString(),
    },
    {
      secret,
      url: "https://www.getdinghy.sh/api/dock/webhook",
      webhookFetchImpl: async (_url, init) => {
        events.push(JSON.parse(String(init.body)))
        return new Response("{}", { status: 200 })
      },
    },
  )

  assert.equal(count, 1)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, "approval.closed")
  assert.equal(events[0].data.approval_id, relayed.approvalId)
})
