import type { SupabaseClient } from "@supabase/supabase-js"
import { DECISION_DEFAULT_TTL_MS, type DecisionRecord } from "@/lib/decisions"
import { getDecision, insertDecision, insertVerdict } from "@/app/api/decisions/store"
import { addEvent, listEvents, type RunEvent } from "@/lib/queue"
import {
  GITHUB_EXECUTED_EVENT,
  GITHUB_PROPOSAL_EVENT,
  computeGithubProposalHash,
  executeApprovedGithubProposal,
  formatGithubArtifactRef,
  formatGithubDecisionSummary,
  formatGithubDecisionTitle,
  parseGithubConnectorAction,
  validateGithubIssueProposal,
  validateGithubPrProposal,
  type ExecutedGithubArtifact,
  type GithubProposal,
} from "@/lib/github-proposals"
import {
  closeMirroredDinghyApprovals,
  relayGithubProposalToDinghy,
  type ConnectorApprovalRecord,
  type DecisionBridgeState,
  type GithubConnectorBridgeAdapter,
} from "@/lib/github-connector-bridge"

export { executeApprovedGithubProposal, type ExecutedGithubArtifact }

export interface StageGithubProposalResult {
  ok: true
  decisionId: string
  artifactRef: string
  artifactHash: string
  reused: boolean
}

function unwrapDetail(ev: RunEvent): Record<string, unknown> {
  const raw = ev.data ?? {}
  if (raw.detail && typeof raw.detail === "object" && !Array.isArray(raw.detail)) {
    return raw.detail as Record<string, unknown>
  }
  return raw
}

function parseStoredProposal(raw: unknown): GithubProposal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const kind = (raw as Record<string, unknown>).kind
  if (kind === "issue") {
    const res = validateGithubIssueProposal(raw)
    return res.ok ? res.value : null
  }
  if (kind === "pr") {
    const res = validateGithubPrProposal(raw)
    return res.ok ? res.value : null
  }
  return null
}

export function supabaseGithubConnectorAdapter(admin: SupabaseClient): GithubConnectorBridgeAdapter {
  return {
    async findLiveConnection(workspaceId: string) {
      const { data } = await admin
        .from("dock_connections")
        .select("id, workspace_id, link_ref")
        .eq("workspace_id", workspaceId)
        .is("revoked_at", null)
        .maybeSingle()
      const row = data as { id: string; workspace_id: string; link_ref: string } | null
      if (!row) return null
      return { id: row.id, workspaceId: row.workspace_id, linkRef: row.link_ref }
    },

    async insertConnectorApproval(input) {
      const { data, error } = await admin
        .from("connector_approvals")
        .insert({
          workspace_id: input.workspaceId,
          owner_id: input.ownerId,
          connection_id: input.connectionId,
          run_id: input.runId,
          action: input.action,
          label: input.label,
          details_hash: input.detailsHash,
          status: "pending",
          expires_at: input.expiresAt,
        })
        .select("id")
        .single()
      if (error || !data) throw new Error(`connector_approvals: ${error?.message ?? "no row"}`)
      return { id: (data as { id: string }).id }
    },

    async loadConnectorApproval(approvalId: string, connectionId: string): Promise<ConnectorApprovalRecord | null> {
      const { data, error } = await admin
        .from("connector_approvals")
        .select("id, workspace_id, owner_id, connection_id, run_id, action, label, details_hash, status, expires_at")
        .eq("id", approvalId)
        .eq("connection_id", connectionId)
        .maybeSingle()
      if (error) throw new Error(`approval: ${error.message}`)
      const r = data as {
        id: string
        workspace_id: string
        owner_id: string
        connection_id: string
        run_id: string | null
        action: unknown
        label: string
        details_hash: string
        status: string
        expires_at: string
      } | null
      if (!r) return null
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        ownerId: r.owner_id,
        connectionId: r.connection_id,
        runId: r.run_id,
        action: r.action,
        label: r.label,
        detailsHash: r.details_hash,
        status: r.status,
        expiresAt: r.expires_at,
      }
    },

    async loadDecision(decisionId: string, workspaceId: string): Promise<DecisionBridgeState | null> {
      const d = await getDecision(admin, decisionId)
      if (!d || d.workspaceId !== workspaceId) return null
      return {
        id: d.id,
        workspaceId: d.workspaceId,
        ownerId: d.ownerId,
        status: d.status,
        artifactRef: d.artifactRef,
        artifactHash: d.artifactHash,
        requestedByRun: d.requestedByRun,
        expiresAt: d.expiresAt,
      }
    },

    async loadProposalForDecision(decision: DecisionBridgeState) {
      if (!decision.requestedByRun) return null
      const events = await listEvents(admin, decision.requestedByRun)
      let matched: GithubProposal | null = null
      for (const ev of events) {
        if (ev.kind !== GITHUB_PROPOSAL_EVENT) continue
        const detail = unwrapDetail(ev)
        if (typeof detail.artifactRef === "string" && detail.artifactRef !== decision.artifactRef) {
          continue
        }
        const parsed = parseStoredProposal(detail.proposal)
        if (parsed) matched = parsed
      }
      if (!matched) return null
      return { proposal: matched, currentHash: computeGithubProposalHash(matched) }
    },

    async claimPendingDecision(params) {
      const claim = admin
        .from("decisions")
        .update({
          status: params.nextStatus,
          decided_by: params.actorId,
          decided_at: params.decidedAt,
          updated_at: params.decidedAt,
        })
        .eq("id", params.decisionId)
        .eq("status", "pending")
      if (params.expectedHash !== undefined) claim.eq("artifact_hash", params.expectedHash)
      const { data, error } = await claim
        .select("id")
        .maybeSingle()
      if (error) throw new Error(`decisions claim: ${error.message}`)
      return Boolean(data)
    },

    async rollbackDecisionToPending(decisionId: string) {
      await admin
        .from("decisions")
        .update({
          status: "pending",
          decided_by: null,
          decided_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", decisionId)
    },

    async recordVerdictAndArtifact(params) {
      if (params.executed) {
        await recordExecutedGithubArtifact({
          admin,
          runId: params.decision.requestedByRun,
          decisionId: params.decision.id,
          executed: params.executed,
        })
      }
      await insertVerdict(admin, {
        decisionId: params.decision.id,
        workspaceId: params.decision.workspaceId,
        actorId: params.actorId,
        verdict: params.verdict,
        status: params.status,
        artifactHash: params.artifactHash,
        reason: params.reason,
        note: params.note,
      })
    },

    async updateConnectorApprovalStatus(params) {
      await admin
        .from("connector_approvals")
        .update({ status: params.status, decided_at: params.decidedAt })
        .eq("id", params.approvalId)
        .eq("status", "pending")
    },

    async closePendingConnectorApprovalsForDecision(params) {
      const { data: pendingRows } = await admin
        .from("connector_approvals")
        .select("id, connection_id, action")
        .eq("workspace_id", params.workspaceId)
        .eq("status", "pending")
      const matches = ((pendingRows ?? []) as Array<{ id: string; connection_id: string; action: unknown }>).filter(
        (r) => parseGithubConnectorAction(r.action)?.decisionId === params.decisionId,
      )
      if (matches.length === 0) return []

      const closed: Array<{ approvalId: string; linkRef: string }> = []
      for (const m of matches) {
        const { data: moved } = await admin
          .from("connector_approvals")
          .update({ status: params.status, decided_at: params.decidedAt })
          .eq("id", m.id)
          .eq("status", "pending")
          .select("id")
          .maybeSingle()
        if (!moved) continue
        const { data: conn } = await admin
          .from("dock_connections")
          .select("link_ref, revoked_at")
          .eq("id", m.connection_id)
          .maybeSingle()
        const c = conn as { link_ref: string; revoked_at: string | null } | null
        if (c && !c.revoked_at) {
          closed.push({ approvalId: m.id, linkRef: c.link_ref })
        }
      }
      return closed
    },
  }
}

export async function claimPendingDecisionRow(
  admin: SupabaseClient,
  params: {
    decisionId: string
    expectedHash?: string
    nextStatus: "approved" | "changes_requested" | "expired"
    actorId: string
    decidedAt: string
  },
): Promise<boolean> {
  return supabaseGithubConnectorAdapter(admin).claimPendingDecision(params)
}

export async function rollbackDecisionRowToPending(admin: SupabaseClient, decisionId: string): Promise<void> {
  return supabaseGithubConnectorAdapter(admin).rollbackDecisionToPending(decisionId)
}

export async function notifyDinghyDecisionClosed(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    decisionId: string
    status: "approved" | "rejected"
    decidedAt: string
  },
): Promise<void> {
  await closeMirroredDinghyApprovals(supabaseGithubConnectorAdapter(admin), params)
}

export async function stageGithubProposalDecision(params: {
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  runId: string
  proposal: GithubProposal
}): Promise<StageGithubProposalResult> {
  const { admin, workspaceId, ownerId, runId, proposal } = params
  const hash = computeGithubProposalHash(proposal)
  const artifactRef = formatGithubArtifactRef(proposal)

  // Deduplicate identical pending proposal within the same run.
  const { data: existing } = await admin
    .from("decisions")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("requested_by_run", runId)
    .eq("artifact_hash", hash)
    .eq("status", "pending")
    .limit(1)
    .maybeSingle()

  if (existing && typeof (existing as { id?: unknown }).id === "string") {
    return {
      ok: true,
      decisionId: (existing as { id: string }).id,
      artifactRef,
      artifactHash: hash,
      reused: true,
    }
  }

  await addEvent(admin, runId, GITHUB_PROPOSAL_EVENT, {
    artifactRef,
    artifactHash: hash,
    proposal,
  })

  const expiresAt = new Date(Date.now() + DECISION_DEFAULT_TTL_MS).toISOString()
  const created = await insertDecision(admin, {
    workspaceId,
    ownerId,
    kind: "approval",
    title: formatGithubDecisionTitle(proposal),
    summary: formatGithubDecisionSummary(proposal),
    artifactRef,
    artifactHash: hash,
    requestedByRun: runId,
    // Agent is the producer; human owner is the reviewer (must stay null so reviewer != producer holds).
    producerId: null,
    options: [],
    reason:
      proposal.kind === "issue"
        ? "Staged by Builder — approve in Inbox or reply Y in Dinghy to create this GitHub issue."
        : "Staged by Builder — approve in Inbox or reply Y in Dinghy to push branch and open this draft pull request.",
    expiresAt,
  })

  await relayGithubProposalToDinghy(supabaseGithubConnectorAdapter(admin), {
    workspaceId,
    ownerId,
    runId,
    decisionId: created.id,
    proposal,
    artifactHash: hash,
    expiresAt,
  })

  return {
    ok: true,
    decisionId: created.id,
    artifactRef,
    artifactHash: hash,
    reused: false,
  }
}

export async function findGithubProposalForDecision(
  client: SupabaseClient,
  decision: DecisionRecord,
): Promise<{ proposal: GithubProposal; currentHash: string } | null> {
  if (!decision.requestedByRun) return null
  const events = await listEvents(client, decision.requestedByRun)
  let matched: GithubProposal | null = null

  for (const ev of events) {
    if (ev.kind !== GITHUB_PROPOSAL_EVENT) continue
    const detail = unwrapDetail(ev)
    if (typeof detail.artifactRef === "string" && detail.artifactRef !== decision.artifactRef) {
      continue
    }
    const parsed = parseStoredProposal(detail.proposal)
    if (parsed) matched = parsed
  }

  if (!matched) return null
  return {
    proposal: matched,
    currentHash: computeGithubProposalHash(matched),
  }
}

export async function recordExecutedGithubArtifact(params: {
  admin: SupabaseClient
  runId: string | null
  decisionId: string
  executed: ExecutedGithubArtifact
}): Promise<void> {
  if (!params.runId) return
  await addEvent(params.admin, params.runId, GITHUB_EXECUTED_EVENT, {
    decisionId: params.decisionId,
    kind: params.executed.kind,
    repo: params.executed.repo,
    number: params.executed.number,
    url: params.executed.url,
    branch: params.executed.branch ?? null,
    ...(params.executed.kind === "pr" ? { base: params.executed.base, fix: params.executed.fix } : {}),
  }).catch(() => null)
  if (params.executed.kind !== "pr") return

  // Both Inbox and Dinghy reach this point only after GitHub created the PR.
  // A telemetry failure must not reopen the approval and duplicate the PR.
  try {
    const { data: run, error } = await params.admin.from("task_runs").select("agent_key")
      .eq("id", params.runId).maybeSingle()
    if (error) throw error
    if (run?.agent_key !== "builder") return

    const { repo, base, fix, pinpoint } = params.executed
    if (!pinpoint) {
      await addEvent(params.admin, params.runId, "pinpoint_unverified", { reason: "missing_scenario" })
    } else if (!base || !fix || base === fix || !/^[0-9a-f]{40}$/.test(base) || !/^[0-9a-f]{40}$/.test(fix)) {
      await addEvent(params.admin, params.runId, "pinpoint_unverified", { reason: "invalid_commits" })
    } else {
      await addEvent(params.admin, params.runId, "pinpoint_request", {
        repo, base, fix, scenario: pinpoint.scenario, fn: pinpoint.fn,
        summary: pinpoint.summary, sources: pinpoint.sources, decisionId: params.decisionId,
      })
    }
  } catch {
    console.warn("Could not record Builder verification metadata for decision", params.decisionId)
  }
}
