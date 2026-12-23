import type { SupabaseClient } from "@supabase/supabase-js"
import { addEvent, addSpend, complete, decideApproval, heartbeat, listEvents, parkForApproval, type TaskRun } from "../queue"
import { artifactHash, DECISION_DEFAULT_TTL_MS, type DecisionRecord } from "../decisions"
import { insertDecision, insertVerdict } from "../../app/api/decisions/store"
import { canSpend, centsFromUsd, EVENT } from "../task-runs"
import { definition, replay, type Receipt } from "./blueprint"
import { pilotContext } from "./pilot"

async function readPilot(db: SupabaseClient, run: TaskRun) {
  const context = pilotContext(db, run)
  const events = await listEvents(db, run.id)
  const pins = events.filter(e => e.kind === "queued")
  if (events.length >= 500 || events.some(e => e.runId !== run.id) || pins.length !== 1 ||
      pins[0].data.engine !== context.adapter.engine || pins[0].data.builderPin !== context.pin || artifactHash(pins[0].data.scope) !== artifactHash(context.scope))
    throw Error("Changed Builder assignment")
  const receipts = events.filter(e => e.kind === "builder_step").map(e => e.data as Receipt)
  const state = replay(context.scope, receipts)
  if (state.spent !== run.spentCents) throw Error("Unreconciled spend")
  return { ...context, events, receipts, state }
}

function card(state: ReturnType<typeof replay>) {
  if (state.stage !== "consent" && state.stage !== "approval") throw Error("Unexpected gate")
  const source = state.stage === "consent" ? "spec" : "build"
  const version = state.history.filter(h => h.stage === source).at(-1)?.evidence
  if (!version) throw Error("Missing artifact")
  return { actionId: state.previous, type: "builder_" + state.stage, amountCents: 0,
    destination: "offline", description: version.slice(0, 500) }
}

const ref = (run: TaskRun, action: string) => "builder-pilot:" + run.id + ":" + action

// Called after the standard Inbox producer, critic, expiry and current artifact checks.
export async function decidePilot(db: SupabaseClient, run: TaskRun, decision: DecisionRecord,
  actor: string, workspace: string, hash: string | null, status: string, reason: string | null) {
  if (run.status !== "awaiting_approval" || actor !== run.ownerId || workspace !== run.workspaceId ||
      decision.ownerId !== actor || decision.workspaceId !== workspace || decision.requestedByRun !== run.id ||
      decision.kind !== "approval" || !hash || hash !== decision.artifactHash ||
      (status !== "approved" && status !== "changes_requested")) return false
  const { state, events } = await readPilot(db, run)
  const action = card(state)
  if (state.status !== "waiting" || decision.artifactRef !== ref(run, action.actionId) ||
      artifactHash(action) !== hash ||
      artifactHash(events.filter(e => e.kind === EVENT.approvalRequested).at(-1)?.data) !== hash) return false

  // Claim once before writing the ledger. A partial failure leaves the run parked.
  const now = new Date().toISOString()
  const { data, error } = await db.from("decisions").update({ status, decided_by: actor, decided_at: now, updated_at: now })
    .eq("id", decision.id).eq("workspace_id", workspace).eq("owner_id", actor).eq("requested_by_run", run.id)
    .eq("status", "pending").eq("artifact_hash", hash).eq("artifact_ref", decision.artifactRef)
    .gt("expires_at", now).select("id")
  if (error || data?.length !== 1) return false
  const approve = status === "approved"
  await insertVerdict(db, { decisionId: decision.id, workspaceId: workspace, actorId: actor,
    verdict: approve ? "approve" : "request_changes", status, artifactHash: hash, reason, note: null })
  return (await decideApproval(db, run.id, approve ? "approve" : "reject", actor, action.actionId)).ok
}

export async function processPilot(db: SupabaseClient, run: TaskRun, worker: string) {
  const { scope, adapter, receipts, events } = await readPilot(db, run)
  const recipe = definition()
  const stop = async (error: string) => {
    await complete(db, run.id, worker, { status: "failed", error })
    return "failed:" + error
  }
  if (run.attempts > run.maxAttempts) return stop("attempt limit")
  for (;;) {
    if (!(await heartbeat(db, run.id, worker))) return "lease_lost"
    const state = replay(scope, receipts)
    if (state.status === "blocked") return stop(state.reason)
    if (state.stage === "staged") {
      return await complete(db, run.id, worker, { status: "succeeded", output: "Synthetic local preview" })
        ? "succeeded" : "lease_lost"
    }
    if (state.history.length >= recipe.maxSteps) return stop("step limit")
    const stage = state.stage
    const rule = recipe.stages[stage]
    let fields: Pick<Receipt, "evidence" | "model" | "critique" | "checks" | "actor" | "cents">
    if (stage === "consent" || stage === "approval") {
      const action = card(state)
      const hash = artifactHash(action)
      const artifactRef = ref(run, action.actionId)
      const { data: existing, error } = await db.from("decisions").select("*").eq("workspace_id", scope.workspace)
        .eq("requested_by_run", run.id).eq("owner_id", scope.owner).eq("artifact_ref", artifactRef).maybeSingle()
      if (error) throw Error("Ambiguous decision")
      const grants = events.filter(e => e.kind === EVENT.approvalGranted && e.data.actionId === action.actionId)
      const requests = events.filter(e => e.kind === EVENT.approvalRequested && e.data.actionId === action.actionId)
      if (requests.length > 1 || (requests.length && artifactHash(requests[0].data) !== hash))
        return stop("changed artifact")
      if (!grants.length) {
        if (existing && (existing.status !== "pending" || existing.artifact_hash !== hash)) return stop("changed decision")
        if (!requests.length) await addEvent(db, run.id, EVENT.approvalRequested, action)
        if (!existing) await insertDecision(db, { workspaceId: scope.workspace, ownerId: scope.owner, kind: "approval",
          title: stage === "consent" ? "Approve Builder spec" : "Approve local preview", summary: action.description,
          artifactRef, artifactHash: hash, requestedByRun: run.id, producerId: null, reason: null,
          options: [{ id: "approve", label: "Approve", description: "Continue offline" },
            { id: "request_changes", label: "Request changes", description: "Stop this run" }],
          expiresAt: new Date(Date.now() + DECISION_DEFAULT_TTL_MS).toISOString() })
        return await parkForApproval(db, run.id, worker) ? "awaiting_approval" : "lease_lost"
      }
      if (grants.length !== 1 || requests.length !== 1 || existing?.status !== "approved" ||
          existing.artifact_hash !== hash || existing.decided_by !== scope.owner) return stop("invalid grant")
      const verdict = await db.from("decision_verdicts").select("id").eq("decision_id", existing.id)
        .eq("workspace_id", scope.workspace).eq("actor_id", scope.owner).eq("artifact_hash", hash)
        .eq("verdict", "approve").eq("status", "approved").maybeSingle()
      if (verdict.error || !verdict.data) return stop("missing verdict")
      fields = { actor: scope.owner, evidence: "approve", cents: 0 }
    } else {
      const estimate = adapter.estimate(stage)
      if (!Number.isSafeInteger(estimate) || !canSpend(state.spent, estimate, scope.budgetCents)) return stop("budget")
      const result = await adapter.perform(stage, state.retries, {
        binding: scope.binding, previous: state.previous, remainingCents: scope.budgetCents - state.spent,
      })
      if (stage === "build" && adapter.engine) {
        const meter = result.meter ?? []
        const known = meter.filter(call => centsFromUsd(call.costUsd) !== null)
        const charge = centsFromUsd(known.reduce((sum, call) => sum + (call.costUsd ?? 0), 0))
        if (charge === null || !Number.isSafeInteger(charge)) return stop("invalid cost")
        const unpriced = !meter.length || known.length !== meter.length
        if (unpriced || result.cents !== charge || meter.some(c => c.status !== 200 || !c.model || c.model !== result.model)) {
          // Retain known partial spend. Missing prices must not become a zero-cost success.
          await addSpend(db, { ...run, spentCents: state.spent }, worker, charge)
          await addEvent(db, run.id, unpriced ? "builder_unpriced" : "builder_invalid_meter",
            { previous: state.previous, meter, knownCents: charge })
          return stop(unpriced ? "unknown cost" : "invalid meter")
        }
      }
      if (result.cents === null || !Number.isSafeInteger(result.cents) || result.cents < 0) return stop("invalid debit")
      fields = { ...result, cents: result.cents }
    }
    const receipt = { ...fields, binding: scope.binding, previous: state.previous, id: state.previous,
      stage, worker: rule.worker, output: rule.output }
    const next = replay(scope, [...receipts, receipt])
    await addSpend(db, { ...run, spentCents: state.spent }, worker, receipt.cents)
    await addEvent(db, run.id, "builder_step", receipt)
    if (next.history.length === state.history.length) return stop(next.reason)
    receipts.push(receipt)
  }
}
