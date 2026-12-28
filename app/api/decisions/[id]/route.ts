import { revisionBrief, revisionReason } from "@/lib/draft-revision"
import { createBriefs, getBrief } from "@/lib/briefs-store"
import { key } from "@/lib/tinker/stable-id"
import { NextResponse } from "next/server"
import { assistantContext, isUuid } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { addEvent, decideApproval, getRun, listEvents } from "@/lib/queue"
import { decideCriticGate } from "@/lib/critic-gate"
import { loadRunCritiqueForApproval } from "@/lib/critic-gate-server"
import {
  artifactHash,
  decisionRefusal,
  isExpired,
  planVerdict,
  reviewerIsProducer,
  runApprovalArtifact,
} from "@/lib/decisions"
import { GithubWriteUnknown, githubUnknown, isGithubProposalArtifactRef } from "@/lib/github-proposals"
import { isCommerceProposalArtifactRef } from "@/lib/commerce-rail"
import {
  executeApprovedCommerceProposal,
  findCommerceProposalForDecision,
  type ExecutedCommerceArtifact,
} from "@/lib/commerce-rail-server"
import {
  claimPendingDecisionRow,
  executeApprovedGithubProposal,
  findGithubProposalForDecision,
  notifyDinghyDecisionClosed,
  recordExecutedGithubArtifact,
  rollbackDecisionRowToPending,
  type ExecutedGithubArtifact,
} from "@/lib/github-proposals-server"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import { recordDecisionFeedbackLesson } from "@/lib/specialist-craft-server"
import { getDecision, insertVerdict, updateDecision } from "../store"

export const dynamic = "force-dynamic"

interface Context {
  params: Promise<{ id: string }>
}

/** GET /api/decisions/:id — one card plus its append-only audit trail. Owner session only. */
export async function GET(request: Request, context: Context) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })
  const { id } = await context.params
  if (!isUuid(id)) return NextResponse.json({ error: "Decision not found" }, { status: 404 })

  const decision = await getDecision(ctx.supabase, id)
  if (!decision) return NextResponse.json({ error: "Decision not found" }, { status: 404 })
  if (decision.status === "pending" && isExpired(decision.expiresAt, Date.now())) {
    await updateDecision(ctx.supabase, decision.id, { status: "expired" })
    decision.status = "expired"
    decision.updatedAt = new Date().toISOString()
  }

  if (new URL(request.url).searchParams.get("preview") === "1") {
    if (decision.workspaceId !== ctx.workspaceId || decision.ownerId !== ctx.userId ||
        decision.status !== "pending" || !decision.artifactRef.startsWith("github:pr:")) {
      return NextResponse.json({error:"Draft unavailable"}, {status:404})
    }
    const draft = await findGithubProposalForDecision(adminClient(), decision)
    if (!draft || draft.currentHash !== decision.artifactHash || draft.proposal.kind !== "pr") {
      return NextResponse.json({error:"Draft changed"}, {status:409})
    }
    return NextResponse.json({
      hash: draft.currentHash,
      files: draft.proposal.files.map(({path,content})=>({path,content}))
    }, {headers:{"Cache-Control":"private, no-store"}})
  }

  const { data: verdictRows, error } = await ctx.supabase
    .from("decision_verdicts")
    .select("*")
    .eq("decision_id", decision.id)
    .order("created_at", { ascending: true })
    .limit(200)
  if (error) return NextResponse.json({ error: "Could not load audit trail" }, { status: 500 })

  return NextResponse.json({
    decision,
    verdicts: (verdictRows ?? []).map((v) => {
      const row = v as Record<string, unknown>
      return {
        id: row.id,
        decisionId: row.decision_id,
        actorId: row.actor_id,
        verdict: row.verdict,
        status: row.status,
        artifactHash: row.artifact_hash,
        reason: row.reason,
        note: row.note,
        createdAt: row.created_at,
      }
    }),
  })
}

/**
 * PATCH /api/decisions/:id — record a verdict. The body must carry the artifact hash the reviewer saw;
 * for run-backed cards the server recomputes the hash from the live run and refuses any stale card.
 * A reason is mandatory for request_changes.
 * - Money-gate approvals go through `decideApproval`.
 * - Staged GitHub write proposals (`github:issue:*` / `github:pr:*`) verify their SHA-256 proposal hash
 *   and execute against the GitHub REST API only on `approved` / `edited_accepted`.
 */
export async function PATCH(request: Request, context: Context) {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })
  const { id } = await context.params
  if (!isUuid(id)) return NextResponse.json({ error: "Decision not found" }, { status: 404 })

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body")
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Malformed JSON body" }, { status: 400 })
  }

  const decision = await getDecision(ctx.supabase, id)
  if (!decision) return NextResponse.json({ error: "Decision not found" }, { status: 404 })

  if (reviewerIsProducer(ctx.userId, decision.producerId)) {
    return NextResponse.json(
      { error: "reviewer_is_producer", message: "The producer of a run cannot approve its own work." },
      { status: 409 },
    )
  }

  const revise = body.revise === true
  if (revise && (body.verdict !== "request_changes" || !decision.artifactRef.startsWith("github:pr:") ||
      decision.ownerId !== ctx.userId || decision.workspaceId !== ctx.workspaceId || ctx.role !== "owner" ||
      !decision.requestedByRun || body.artifactHash !== decision.artifactHash)) {
    return NextResponse.json({ error: "Refresh this draft before sending it back." }, { status:409 })
  }
  const plan = planVerdict({ verdict: body.verdict, kind: decision.kind, reason: revise ? revisionReason(body.reason) : body.reason, note: body.note })
  if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 400 })

  // Task 6 hard gate: unresolved cross-model P0s on the producing run block approval unless the
  // owner explicitly passes `overrideCritique: true`. Evaluated before any claim or execution so a
  // 409 never leaves a half-claimed row. Kill switch: DOCK_CRITIC_HARD_GATE=off.
  const isPilot = decision.artifactRef.startsWith("builder-pilot:")
  const overrideCritique = !isPilot && body.overrideCritique === true
  const criticGate = decideCriticGate({
    status: plan.status,
    ...(plan.status === "approved" || plan.status === "edited_accepted"
      ? await loadRunCritiqueForApproval(adminClient(), decision.requestedByRun)
      : { critique: null, loadError: false }),
    overrideCritique,
    gateEnabled: process.env.DOCK_CRITIC_HARD_GATE?.trim().toLowerCase() !== "off",
  })
  if (criticGate.kind !== "allow") return NextResponse.json(criticGate.body, { status: criticGate.status })
  const criticAuditNote = criticGate.auditNote

  const isGithubProposal = isGithubProposalArtifactRef(decision.artifactRef)
  const isCommerceProposal = isCommerceProposalArtifactRef(decision.artifactRef)
  let githubFound: Awaited<ReturnType<typeof findGithubProposalForDecision>> = null
  let commerceFound: Awaited<ReturnType<typeof findCommerceProposalForDecision>> = null
  let currentHash: string | null = null

  if (isGithubProposal) {
    githubFound = await findGithubProposalForDecision(adminClient(), decision)
    currentHash = githubFound?.currentHash ?? null
  } else if (isCommerceProposal) {
    commerceFound = await findCommerceProposalForDecision(adminClient(), decision)
    currentHash = commerceFound?.currentHash ?? null
  } else if (decision.requestedByRun) {
    const run = await getRun(ctx.supabase, decision.requestedByRun)
    if (run) {
      const events = await listEvents(ctx.supabase, decision.requestedByRun)
      const artifact = runApprovalArtifact({ payload: run.payload, events })
      if (artifact) currentHash = artifactHash(artifact)
    }
  }

  const now = Date.now()
  const clientHash = typeof body.artifactHash === "string" && body.artifactHash ? body.artifactHash : null
  const refusal = decisionRefusal({
    status: decision.status,
    expiresAt: decision.expiresAt,
    now,
    storedHash: decision.artifactHash,
    expectedHash: clientHash ?? currentHash,
    currentHash,
  })
  if (refusal) {
    const status = refusal === "not_pending" ? 409 : refusal === "expired" ? 410 : 409
    return NextResponse.json({ error: refusal }, { status })
  }

  if (isPilot) {
    const run = decision.requestedByRun ? await getRun(ctx.supabase, decision.requestedByRun) : null
    const { decidePilot } = await import("@/lib/factory/worker")
    if (!run || !(await decidePilot(ctx.supabase, run, decision, ctx.userId, ctx.workspaceId,
        clientHash, plan.status, plan.reason).catch(() => false))) {
      return NextResponse.json({ error: "changed" }, { status: 409 })
    }
    return NextResponse.json({ decision: await getDecision(ctx.supabase, decision.id) })
  }

  let revisionId: string | undefined
  let revision: ReturnType<typeof revisionBrief> | undefined
  let projectId: string | null = null
  if (revise) {
    const run = decision.requestedByRun ? await getRun(ctx.supabase, decision.requestedByRun) : null
    if (!run || run.workspaceId !== ctx.workspaceId || run.ownerId !== ctx.userId ||
        githubFound?.proposal.kind !== "pr" || currentHash !== decision.artifactHash) {
      return NextResponse.json({error:"Couldn’t verify the original draft."},{status:409})
    }
    const review = await loadRunCritiqueForApproval(adminClient(), run.id)
    if (review.loadError) return NextResponse.json({error:"Couldn’t load the review. Please retry."},{status:503})
    const source = typeof run.payload.briefId === "string" ? await getBrief(ctx.supabase,run.payload.briefId) : null
    const original = source?.context.startsWith("Revision of ") ? source.context.split("\n").slice(1).join(" ") : source?.goal
    revision = revisionBrief(githubFound.proposal, review.critique, original || githubFound.proposal.title, plan.reason!, id)
    projectId = run.projectId
  }
  let executedGithub: ExecutedGithubArtifact | null = null
  let executedCommerce: ExecutedCommerceArtifact | null = null
  const runId = decision.requestedByRun
  const decidedAt = new Date(now).toISOString()

  if(decision.artifactRef.startsWith("tinker:")){
    if(ctx.role!=="owner"||ctx.userId!==decision.ownerId||ctx.workspaceId!==decision.workspaceId||decision.requestedByRun||clientHash!==decision.artifactHash)
      return NextResponse.json({error:"Tracker owner and current decision required."},{status:403})
    const [,canvasId,toolId,rawRank]=decision.artifactRef.split(":")
    if(!isUuid(canvasId)||!isUuid(toolId)||!["approved","changes_requested"].includes(plan.status))return NextResponse.json({error:"Invalid tracker verdict"},{status:400})
    if(plan.status!=="snoozed"){
      const {decideTracker}=await import("@/lib/tinker/automation")
      const db=adminClient()
      const claimed=await claimPendingDecisionRow(db,{decisionId:decision.id,nextStatus:plan.status==="approved"?"approved":"changes_requested",actorId:ctx.userId,decidedAt})
      if(!claimed)return NextResponse.json({error:"Already decided."},{status:409})
      try{
        await decideTracker(db,{workspaceId:ctx.workspaceId,ownerId:ctx.userId,canvasId,toolId},Number(rawRank),decision.id,decision.artifactHash,plan.status==="approved")
      }catch{
        await rollbackDecisionRowToPending(db,decision.id)
        return NextResponse.json({error:"Tracker changed or paused. Review the latest action and request changes."},{status:409})
      }
    }
  }else if (isCommerceProposal) {
    if (plan.status === "approved" || plan.status === "edited_accepted" || plan.status === "changes_requested") {
      const claimStatus = plan.status === "changes_requested" ? "changes_requested" : "approved"
      const wonClaim = await claimPendingDecisionRow(adminClient(), {
        decisionId: decision.id,
        nextStatus: claimStatus,
        actorId: ctx.userId,
        decidedAt,
      })
      if (!wonClaim) {
        return NextResponse.json({ error: "not_pending" }, { status: 409 })
      }
    }

    if (plan.status === "approved" || plan.status === "edited_accepted") {
      if (!commerceFound) {
        await rollbackDecisionRowToPending(adminClient(), decision.id)
        return NextResponse.json(
          { error: "Stored Commerce proposal payload could not be located for this decision." },
          { status: 409 },
        )
      }
      try {
        executedCommerce = await executeApprovedCommerceProposal(adminClient(), {
          workspaceId: decision.workspaceId,
          ownerId: decision.ownerId,
          decisionId: decision.id,
          proposal: commerceFound.proposal,
        })
      } catch (err) {
        await rollbackDecisionRowToPending(adminClient(), decision.id)
        const message = err instanceof Error ? err.message : "Commerce execution failed"
        return NextResponse.json({ error: message }, { status: 422 })
      }
    }
  } else if (isGithubProposal) {
    if (plan.status === "approved" || plan.status === "edited_accepted" || plan.status === "changes_requested") {
      // Atomic single-winner claim shared with Dinghy's connector approval endpoint so concurrent
      // web Inbox + iMessage Y/N taps can never execute the same GitHub PR/Issue twice.
      const claimStatus = plan.status === "changes_requested" ? "changes_requested" : "approved"
      const wonClaim = await claimPendingDecisionRow(adminClient(), {
        decisionId: decision.id,
        nextStatus: claimStatus,
        expectedHash: decision.artifactHash,
        actorId: ctx.userId,
        decidedAt,
      })
      if (!wonClaim) {
        return NextResponse.json({ error: "not_pending" }, { status: 409 })
      }
    }

    if (revision) {
      revisionId = key("draft-revision/"+decision.workspaceId+"/"+decision.id)
      try {
        await createBriefs(ctx.supabase, {workspaceId:ctx.workspaceId,ownerId:ctx.userId}, {
          projectId, conversationId:null, proposals:[revision], defaultAgentKey:"builder", revisionId
        })
      } catch {
        // A ledger write can fail after insertion. Never create two briefs on a retry.
        const saved = await getBrief(ctx.supabase, revisionId)
        if (!saved || saved.ownerId !== ctx.userId || saved.workspaceId !== ctx.workspaceId || saved.context !== revision.context) {
          await rollbackDecisionRowToPending(adminClient(), decision.id)
          return NextResponse.json({error:"Couldn’t prepare the revision. Your draft is still pending."},{status:503})
        }
      }
    }

    if (plan.status === "approved" || plan.status === "edited_accepted") {
      if (!githubFound) {
        await rollbackDecisionRowToPending(adminClient(), decision.id)
        return NextResponse.json(
          { error: "Stored GitHub proposal payload could not be located for this decision." },
          { status: 409 },
        )
      }
      try {
        const ghCfg = await resolveWorkspaceGithubRuntimeConfig(adminClient(), {
          workspaceId: decision.workspaceId,
          ownerId: decision.ownerId,
          isOwnerHint: Boolean(ctx.isOwner),
        })
        executedGithub = await executeApprovedGithubProposal(githubFound.proposal, {
          token: ghCfg.token,
          allowEnvFallback: false,
        })
        await recordExecutedGithubArtifact({
          admin: adminClient(),
          runId,
          decisionId: decision.id,
          executed: executedGithub,
        })
      } catch (err) {
        if (err instanceof GithubWriteUnknown || executedGithub?.kind === "pr") {
          return NextResponse.json(githubUnknown, { status: 409 })
        }
        await rollbackDecisionRowToPending(adminClient(), decision.id)
        const message = err instanceof Error ? err.message : "GitHub execution failed"
        return NextResponse.json({ error: message }, { status: 422 })
      }
    }
  } else if (runId && (plan.status === "approved" || plan.status === "edited_accepted")) {
    const result = await decideApproval(ctx.supabase, runId, "approve", ctx.userId)
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 409 })
  } else if (runId && plan.status === "changes_requested") {
    const result = await decideApproval(ctx.supabase, runId, "reject", ctx.userId)
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 409 })
  }

  let snoozedUntil: string | null = null
  if (plan.status === "snoozed") {
    const raw = body.snoozeUntil
    const parsed = typeof raw === "string" && raw.trim() ? Date.parse(raw) : NaN
    snoozedUntil = Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date(now + 24 * 60 * 60 * 1000).toISOString()
  }

  const effectiveNote = executedGithub
    ? [
        plan.note,
        criticAuditNote,
        `Executed on GitHub (${executedGithub.kind === "issue" ? `Issue #${executedGithub.number}` : `Draft PR #${executedGithub.number}`}): ${executedGithub.url}`,
      ]
        .filter(Boolean)
        .join(" — ")
        .slice(0, 2000)
    : executedCommerce
      ? [plan.note, criticAuditNote, executedCommerce.summaryText].filter(Boolean).join(" — ").slice(0, 2000)
      : criticAuditNote
        ? [plan.note, criticAuditNote].filter(Boolean).join(" — ").slice(0, 2000)
        : plan.note

  await insertVerdict(ctx.supabase, {
    decisionId: decision.id,
    workspaceId: decision.workspaceId,
    actorId: ctx.userId,
    verdict: plan.verdict,
    status: plan.status,
    artifactHash: clientHash ?? currentHash ?? decision.artifactHash,
    reason: plan.reason,
    note: effectiveNote,
  })
  // Secondary, best-effort breadcrumb on the producing run. The verdict row above is the
  // authoritative audit record of the override.
  if (overrideCritique && criticAuditNote?.startsWith("Approved despite") && runId) {
    await addEvent(adminClient(), runId, "critic_gate_override", {
      actorId: ctx.userId,
      decisionId: decision.id,
      note: criticAuditNote,
    }).catch((err) => console.error("critic_gate_override event failed:", err instanceof Error ? err.message : String(err)))
  }
  await updateDecision(ctx.supabase, decision.id, {
    status: plan.status,
    decidedBy: ctx.userId,
    decidedAt,
    snoozedUntil,
  })

  await recordDecisionFeedbackLesson(adminClient(), {
    workspaceId: decision.workspaceId,
    ownerId: ctx.userId,
    decisionTitle: decision.title,
    decisionKind: decision.kind,
    requestedByRun: decision.requestedByRun,
    status: plan.status,
    reason: plan.reason,
    note: plan.note,
  })

  if (
    (isGithubProposal || isCommerceProposal) &&
    (plan.status === "approved" || plan.status === "edited_accepted" || plan.status === "changes_requested")
  ) {
    await notifyDinghyDecisionClosed(adminClient(), {
      workspaceId: decision.workspaceId,
      decisionId: decision.id,
      status: plan.status === "changes_requested" ? "rejected" : "approved",
      decidedAt,
    })
  }

  const updated = await getDecision(ctx.supabase, decision.id)
  return NextResponse.json({
    decision: updated, revisionId,
    ...(executedGithub ? { executed: executedGithub } : {}),
    ...(executedCommerce ? { executed: executedCommerce } : {}),
  })
}
