import type { SupabaseClient } from "@supabase/supabase-js"
import { DECISION_DEFAULT_TTL_MS, type DecisionRecord } from "@/lib/decisions"
import { insertDecision } from "@/app/api/decisions/store"
import { addEvent, listEvents, type RunEvent } from "@/lib/queue"
import {
  GITHUB_EXECUTED_EVENT,
  GITHUB_PROPOSAL_EVENT,
  computeGithubProposalHash,
  executeApprovedGithubProposal,
  formatGithubArtifactRef,
  formatGithubDecisionSummary,
  formatGithubDecisionTitle,
  validateGithubIssueProposal,
  validateGithubPrProposal,
  type ExecutedGithubArtifact,
  type GithubProposal,
} from "@/lib/github-proposals"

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
        ? "Staged by Builder — approve in Inbox to create this GitHub issue."
        : "Staged by Builder — approve in Inbox to push branch and open this draft pull request.",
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
  }).catch(() => null)
}
