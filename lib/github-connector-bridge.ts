// Bridge between staged GitHub Issue/PR proposals (`public.decisions`) and the
// Dinghy iMessage connector (`public.connector_approvals` + HMAC webhooks).
// Uses relative imports only (zero `@/` aliases) so `node --test` exercises the
// full state machine, HMAC signing, atomic single-execution lock, and GitHub API
// execution directly under Node 25.

import { decisionRefusal } from "./connector-rules.ts"
import { sendConnectorEvent } from "./connector-webhook.ts"
import { dockDecisionDeepLink } from "./dock-deep-links.ts"
import {
  GithubWriteUnknown,
  githubUnknown,
  computeGithubProposalHash,
  executeApprovedGithubProposal,
  formatExecutedGithubSummaryText,
  formatGithubConnectorApprovalFields,
  parseGithubConnectorAction,
  type ExecutedGithubArtifact,
  type GithubProposal,
} from "./github-proposals.ts"

export interface LiveWorkspaceConnection {
  id: string
  workspaceId: string
  linkRef: string
}

export interface ConnectorApprovalRecord {
  id: string
  workspaceId: string
  ownerId: string
  connectionId: string
  runId: string | null
  action: unknown
  label: string
  detailsHash: string
  status: string
  expiresAt: string
}

export interface DecisionBridgeState {
  id: string
  workspaceId: string
  ownerId: string
  status: string
  artifactRef: string
  artifactHash: string
  requestedByRun: string | null
  expiresAt: string | null
}

export interface GithubConnectorBridgeAdapter {
  findLiveConnection(workspaceId: string): Promise<LiveWorkspaceConnection | null>
  insertConnectorApproval(input: {
    workspaceId: string
    ownerId: string
    connectionId: string
    runId: string
    action: Record<string, unknown>
    label: string
    detailsHash: string
    expiresAt: string
  }): Promise<{ id: string }>
  loadConnectorApproval(approvalId: string, connectionId: string): Promise<ConnectorApprovalRecord | null>
  loadDecision(decisionId: string, workspaceId: string): Promise<DecisionBridgeState | null>
  loadProposalForDecision(decision: DecisionBridgeState): Promise<{ proposal: GithubProposal; currentHash: string } | null>
  /**
   * Atomically transitions `decisions.status` from `'pending'` to `nextStatus` (`WHERE id = $1 AND status = 'pending'`).
   * Returns `true` strictly for the single winner across concurrent web `/inbox` and iMessage `Y/N` requests.
   */
  claimPendingDecision(params: {
    decisionId: string
    expectedHash?: string
    nextStatus: "approved" | "changes_requested" | "expired"
    actorId: string
    decidedAt: string
  }): Promise<boolean>
  rollbackDecisionToPending(decisionId: string): Promise<void>
  recordVerdictAndArtifact(params: {
    decision: DecisionBridgeState
    actorId: string
    verdict: "approve" | "request_changes"
    status: "approved" | "changes_requested"
    artifactHash: string
    reason: string | null
    note: string | null
    executed: ExecutedGithubArtifact | null
  }): Promise<void>
  updateConnectorApprovalStatus(params: {
    approvalId: string
    status: "approved" | "rejected" | "expired"
    decidedAt: string
  }): Promise<void>
  closePendingConnectorApprovalsForDecision(params: {
    workspaceId: string
    decisionId: string
    status: "approved" | "rejected"
    decidedAt: string
  }): Promise<Array<{ approvalId: string; linkRef: string }>>
}

export interface BridgeWebhookConfig {
  secret?: string
  url?: string
  dockPublicOrigin?: string
  webhookFetchImpl?: typeof fetch
  githubFetchImpl?: typeof fetch
  githubToken?: string | null
  allowGithubEnvFallback?: boolean
  now?: () => number
}

/**
 * Mirrors a newly staged GitHub proposal decision into `connector_approvals` and
 * dispatches the HMAC-signed `approval.requested` webhook to Dinghy when the workspace
 * has an active Dinghy link. Best-effort: never throws into the worker run.
 */
export async function relayGithubProposalToDinghy(
  adapter: Pick<GithubConnectorBridgeAdapter, "findLiveConnection" | "insertConnectorApproval">,
  params: {
    workspaceId: string
    ownerId: string
    runId: string
    decisionId: string
    proposal: GithubProposal
    artifactHash: string
    expiresAt: string
  },
  cfg: BridgeWebhookConfig = {},
): Promise<{ relayed: boolean; approvalId: string | null }> {
  try {
    const conn = await adapter.findLiveConnection(params.workspaceId)
    if (!conn) return { relayed: false, approvalId: null }

    const fields = formatGithubConnectorApprovalFields(params.proposal, params.decisionId)
    const created = await adapter.insertConnectorApproval({
      workspaceId: params.workspaceId,
      ownerId: params.ownerId,
      connectionId: conn.id,
      runId: params.runId,
      action: fields.actionEnvelope as unknown as Record<string, unknown>,
      label: fields.label,
      detailsHash: params.artifactHash,
      expiresAt: params.expiresAt,
    })

    const origin = (cfg.dockPublicOrigin ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://dock-harness.vercel.app").replace(
      /\/+$/,
      "",
    )
    await sendConnectorEvent({
      secret: cfg.secret ?? process.env.DINGHY_WEBHOOK_SECRET,
      url: cfg.url ?? process.env.DINGHY_WEBHOOK_URL,
      linkRef: conn.linkRef,
      workspaceId: params.workspaceId,
      type: "approval.requested",
      fetchImpl: cfg.webhookFetchImpl,
      data: {
        approval_id: created.id,
        label: fields.label,
        action: fields.action,
        amount_text: null,
        destination: fields.destination,
        details_hash: params.artifactHash,
        expires_at: params.expiresAt,
        card_url: dockDecisionDeepLink(origin, params.decisionId),
      },
    })

    return { relayed: true, approvalId: created.id }
  } catch {
    return { relayed: false, approvalId: null }
  }
}

/**
 * Handles Dinghy's `POST /api/connector/approvals/[id]/decision` when `connector_approvals.action`
 * carries `kind === "github_proposal"`. Enforces 64-char SHA-256 hash parity, single-winner atomic
 * claim on `decisions`, GitHub branch/PR execution, and audit-trail recording.
 */
export async function decideGithubConnectorApproval(
  adapter: GithubConnectorBridgeAdapter,
  params: {
    approval: ConnectorApprovalRecord
    decision: "approve" | "reject"
    expectedDetailsHash: string
    feedback?: string | null
  },
  cfg: BridgeWebhookConfig = {},
): Promise<{ status: number; body: Record<string, unknown>; rejectedContext?: string }> {
  const ghAction = parseGithubConnectorAction(params.approval.action)
  if (!ghAction) {
    return { status: 400, body: { error: "Not a GitHub proposal approval" } }
  }

  const nowMs = cfg.now ? cfg.now() : Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const decisionRow = await adapter.loadDecision(ghAction.decisionId, params.approval.workspaceId)
  if (!decisionRow) {
    return { status: 404, body: { error: "Linked decision not found" } }
  }

  if (decisionRow.ownerId !== params.approval.ownerId || decisionRow.workspaceId !== params.approval.workspaceId ||
      decisionRow.requestedByRun !== params.approval.runId || decisionRow.artifactHash !== params.approval.detailsHash)
    return { status: 422, body: { error: "Approval details changed; review again" } }
  const found = await adapter.loadProposalForDecision(decisionRow)
  const currentHash = found ? computeGithubProposalHash(found.proposal) : null
  const combinedStatus =
    params.approval.status === "pending" && decisionRow.status === "pending"
      ? "pending"
      : "decided"

  const refusal = decisionRefusal({
    status: combinedStatus,
    expiresAt: new Date(Math.min(Date.parse(params.approval.expiresAt),
      decisionRow.expiresAt ? Date.parse(decisionRow.expiresAt) : Infinity)),
    now: nowMs,
    storedHash: params.approval.detailsHash,
    expectedHash: params.expectedDetailsHash,
    currentHash,
  })

  if (refusal === "expired") {
    await adapter.updateConnectorApprovalStatus({
      approvalId: params.approval.id,
      status: "expired",
      decidedAt: nowIso,
    })
    await adapter.claimPendingDecision({
      decisionId: decisionRow.id,
      nextStatus: "expired",
      actorId: params.approval.ownerId,
      decidedAt: nowIso,
    })
    return { status: 410, body: { error: "Approval expired" } }
  }
  if (refusal === "not_pending") {
    return { status: 409, body: { error: "Approval already decided" } }
  }
  if (refusal === "changed") {
    return { status: 422, body: { error: "Approval details changed; review again" } }
  }

  const nextDecisionStatus = params.decision === "approve" ? "approved" : "changes_requested"
  const claimed = await adapter.claimPendingDecision({
    decisionId: decisionRow.id,
    nextStatus: nextDecisionStatus,
    expectedHash: decisionRow.artifactHash,
    actorId: params.approval.ownerId,
    decidedAt: nowIso,
  })
  if (!claimed) {
    return { status: 409, body: { error: "Approval already decided" } }
  }

  if (params.decision === "reject") {
    const cleanFeedback = typeof params.feedback === "string" && params.feedback.trim() ? params.feedback.trim() : null
    await adapter.updateConnectorApprovalStatus({
      approvalId: params.approval.id,
      status: "rejected",
      decidedAt: nowIso,
    })
    await adapter.recordVerdictAndArtifact({
      decision: decisionRow,
      actorId: params.approval.ownerId,
      verdict: "request_changes",
      status: "changes_requested",
      artifactHash: params.expectedDetailsHash,
      reason: cleanFeedback ?? "Rejected via Dinghy iMessage",
      note: cleanFeedback ? `Founder coaching via Dinghy: ${cleanFeedback}` : null,
      executed: null,
    })
    const rejectedContext = found
      ? `GitHub ${found.proposal.kind} on ${found.proposal.repo}: "${found.proposal.title}"`
      : params.approval.label
    return {
      status: 200,
      body: {
        status: "rejected",
        summary_text: `Rejected. ${params.approval.label} was cancelled.`,
      },
      rejectedContext,
    }
  }

  if (!found) {
    await adapter.rollbackDecisionToPending(decisionRow.id)
    return { status: 409, body: { error: "Stored GitHub proposal payload missing" } }
  }

  let executed: ExecutedGithubArtifact
  try {
    executed = await executeApprovedGithubProposal(found.proposal, {
      token: cfg.githubToken,
      allowEnvFallback: cfg.allowGithubEnvFallback,
      fetchImpl: cfg.githubFetchImpl,
    })
  } catch (err) {
    if (err instanceof GithubWriteUnknown) return { status: 409, body: githubUnknown }
    await adapter.rollbackDecisionToPending(decisionRow.id)
    const msg = err instanceof Error ? err.message : "GitHub execution failed"
    return { status: 422, body: { error: msg } }
  }

  const summaryText = formatExecutedGithubSummaryText(executed)
  try {
    await adapter.updateConnectorApprovalStatus({
      approvalId: params.approval.id,
      status: "approved",
      decidedAt: nowIso,
    })
    await adapter.recordVerdictAndArtifact({
      decision: decisionRow,
      actorId: params.approval.ownerId,
      verdict: "approve",
      status: "approved",
      artifactHash: params.expectedDetailsHash,
      reason: null,
      note: `Approved via Dinghy iMessage — ${summaryText}`,
      executed,
    })
  } catch (err) {
    if (executed.kind === "pr") return { status: 409, body: githubUnknown }
    throw err
  }

  return {
    status: 200,
    body: {
      status: "approved",
      artifact_url: executed.url,
      artifact_number: executed.number,
      summary_text: summaryText,
    },
  }
}

/**
 * Called after the owner approves or rejects a GitHub proposal in Dock's web `/inbox`
 * so any mirrored `connector_approvals` row is closed and Dinghy receives `approval.closed`.
 */
export async function closeMirroredDinghyApprovals(
  adapter: Pick<GithubConnectorBridgeAdapter, "closePendingConnectorApprovalsForDecision">,
  params: {
    workspaceId: string
    decisionId: string
    status: "approved" | "rejected"
    decidedAt: string
  },
  cfg: BridgeWebhookConfig = {},
): Promise<number> {
  try {
    const closed = await adapter.closePendingConnectorApprovalsForDecision(params)
    for (const item of closed) {
      await sendConnectorEvent({
        secret: cfg.secret ?? process.env.DINGHY_WEBHOOK_SECRET,
        url: cfg.url ?? process.env.DINGHY_WEBHOOK_URL,
        linkRef: item.linkRef,
        workspaceId: params.workspaceId,
        type: "approval.closed",
        fetchImpl: cfg.webhookFetchImpl,
        data: { approval_id: item.approvalId },
      })
    }
    return closed.length
  } catch {
    return 0
  }
}
