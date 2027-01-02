import { fixtureWorkspace } from "./specialist-fixture.ts"
import { isDeepStrictEqual } from "node:util"
import { turnKey } from "./chief-turn.ts"
import { pilotContext, writePilot } from "./factory/pilot"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import {
  EVENT,
  RUN_TARGETS,
  canDecideRun,
  planDecision,
  statusAfterDecision,
  type ProposedAction,
  type RunStatus,
  type RunTarget,
} from "@/lib/task-runs"
import { connectorApprovalParked, connectorRunFinished } from "@/lib/connector-events"
import { resolveRunMode } from "@/lib/agent-mode"

// Task queue data layer (migration 0005). Owner calls pass the signed-in session client (RLS applies).
// Worker calls pass the service-role client: they claim, heartbeat and complete runs for any workspace.

export interface TaskRun {
  id: string
  workspaceId: string
  ownerId: string
  projectId: string | null
  agentId: string | null
  agentKey: string
  target: RunTarget
  status: RunStatus
  payload: Record<string, unknown>
  model: string | null
  budgetCents: number
  spentCents: number
  leaseOwner: string | null
  leaseUntil: string | null
  attempts: number
  maxAttempts: number
  error: string | null
  output: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  /** Who the run acts as/for. agent_token runs are always null: the token is a credential, not a person. */
  actingAs?: string | null
  /** How the run was initiated. */
  actorKind?: StoredActorKind
  /** Correlation id for the credential/connection that acted, when one applies. */
  actorRef?: string | null
}

export interface RunEvent {
  id: string
  runId: string
  kind: string
  data: Record<string, unknown>
  createdAt: string
}

/** Who initiated a run. `owner` = the signed-in owner; `agent_token` = machine credential; `connector` = Dinghy connector. */
export const ACTOR_KINDS = ["owner", "agent_token", "connector"] as const
export type ActorKind = (typeof ACTOR_KINDS)[number]

/**
 * Attribution value read back from the DB. `"unknown"` is returned only when the stored
 * actor_kind is missing or outside ACTOR_KINDS (e.g. a deployment where migration 0015 has
 * not been applied). It is never resolved to a person: fail closed, never guess.
 */
export type StoredActorKind = ActorKind | "unknown"

/** Maps a raw actor_kind column value. Anything unexpected becomes "unknown". */
export function normalizeActorKind(value: unknown): StoredActorKind {
  return (ACTOR_KINDS as readonly string[]).includes(value as string) ? (value as ActorKind) : "unknown"
}

const MAX_ACTOR_REF = 200

/** Trims and length-clips an actor_ref. Null/empty becomes null (no invented correlation id). */
export function normalizeActorRef(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, MAX_ACTOR_REF) : null
}

function actorKindFor(input: EnqueueInput): ActorKind {
  // Caller-specified kind wins and is validated. When it is omitted, connector metadata is
  // authoritative: lib/connector.ts (outside this worktree's edit scope) enqueues through the
  // connector path, so deriving 'connector' here keeps those runs attributed correctly without
  // weakening the caller contract. Everything else defaults to 'owner'.
  const raw = input.actorKind ?? (input.connector ? "connector" : "owner")
  if (!(ACTOR_KINDS as readonly string[]).includes(raw)) throw new Error(`invalid actor kind: ${String(raw)}`)
  return raw
}

export const DEFAULT_LEASE_SECONDS = 180

function fromRow(r: Record<string, unknown>): TaskRun {
  return {
    id: r.id as string,
    workspaceId: r.workspace_id as string,
    ownerId: r.owner_id as string,
    projectId: (r.project_id as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    agentKey: r.agent_key as string,
    target: r.target as RunTarget,
    status: r.status as RunStatus,
    payload: (r.payload as Record<string, unknown>) ?? {},
    model: (r.model as string | null) ?? null,
    budgetCents: r.budget_cents as number,
    spentCents: r.spent_cents as number,
    leaseOwner: (r.lease_owner as string | null) ?? null,
    leaseUntil: (r.lease_until as string | null) ?? null,
    attempts: r.attempts as number,
    maxAttempts: r.max_attempts as number,
    error: (r.error as string | null) ?? null,
    output: (r.output as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    startedAt: (r.started_at as string | null) ?? null,
    finishedAt: (r.finished_at as string | null) ?? null,
    actingAs: (r.acting_as as string | null) ?? null,
    actorKind: normalizeActorKind(r.actor_kind),
    actorRef: normalizeActorRef(r.actor_ref as string | null | undefined),
  }
}

function eventFromRow(r: Record<string, unknown>): RunEvent {
  return {
    id: r.id as string,
    runId: r.run_id as string,
    kind: r.kind as string,
    data: (r.data as Record<string, unknown>) ?? {},
    createdAt: r.created_at as string,
  }
}

export interface EnqueueInput {
  /** Server-generated idempotency key for a single tracker check. */
  trackerRunId?: string
  /** One confirmed canvas action. A receipt lookup can never enqueue work. */
  tinkerApproval?: { id: string; scope: string; lookupOnly: boolean }
  builderPilot?: boolean
  /** Trusted stable UUID reused after an ambiguous enrollment result. */
  builderRunId?: string
  workspaceId: string
  ownerId: string
  projectId: string | null
  agentId: string | null
  agentKey: string
  target: RunTarget
  prompt: string
  model: string | null
  budgetCents: number
  tinker?: import("./tinker/contract").TinkerRef
  proposedAction?: ProposedAction | null
  /** Set when the run was approved from a project brief. The worker uses it to write the outcome back. */
  briefId?: string | null
  /** Complete DAG binding at insert time. A queued row may be leased immediately. */
  briefStep?: {
    events: SupabaseClient
    stepId: string
    dependsOnStepIds: string[]
    dependsOnRunIds: string[]
    requiresProposal?: boolean
    landingBinding?: object
  }
  /** Only for a single approved specialist assignment. Events are service-write-only. */
  specialist?: { runId: string; eventId: string }
  /** Assistant conversation the run was started from. The approval card for the thread matches on it. */
  conversationId?: string | null
  /** Why this model was used: chosen in the composer, or the agent's default. Shown on the approval card. */
  modelReason?: string | null
  /** Explicit run mode ("plan" | "build" | "explore"). Overridden to "explore" when `explore: true`. */
  mode?: "plan" | "build" | "explore"
  /** Resolved from the agent's explore flag by the caller. Forces payload.mode to "explore" (read-only). */
  explore?: boolean
  /** Set when the run came from a Dinghy connector. Used for run dedupe and for the webhook back to Dinghy. */
  connector?: { connectionId: string; clientMessageId: string } | null
  // ── Attribution (WS5) ─────────────────────────────────────────────────────────────
  /** Human the run acts as/for. Defaults to ownerId. Forced null for agent_token runs. */
  actingAs?: string | null
  /** How the run was initiated. Defaults to 'owner' ('connector' when connector metadata is present). */
  actorKind?: ActorKind
  /** Correlation id (credential/connection). Clipped to 200 chars. */
  actorRef?: string | null
}

export function tinkerApprovalId(workspaceId:string, ownerId:string, approvalId:string) {
  return turnKey("request", "tinker-approval", workspaceId, ownerId, approvalId)
}

/** Owner-side insert. RLS requires owner_id = auth.uid() and a workspace the user owns. */
export async function enqueueRun(supabase: SupabaseClient, input: EnqueueInput): Promise<TaskRun> {
  if (!(RUN_TARGETS as readonly string[]).includes(input.target)) throw new Error("invalid target")
  const actorKind = actorKindFor(input)
  // Never invent an owner for agent_token actions: the token identifies the credential,
  // not a person. Any caller-supplied actingAs is deliberately ignored on this path.
  const actingAs = actorKind === "agent_token" ? null : input.actingAs ?? input.ownerId
  const actorRef = normalizeActorRef(input.actorRef)

  const payload: Record<string, unknown> = { prompt: input.prompt }
  if (input.tinker) payload.tinker = input.tinker
  if (input.proposedAction) payload.proposedAction = input.proposedAction
  if (input.briefId) payload.briefId = input.briefId
  if (input.briefStep) {
    const step = input.briefStep
    payload.stepId = step.stepId
    payload.dependsOnStepIds = step.dependsOnStepIds
    payload.dependsOnRunIds = step.dependsOnRunIds
    if (step.requiresProposal) payload.requiresProposal = true
    if (step.landingBinding) payload.landingBinding = step.landingBinding
  }
  if (input.specialist) {
    if (!input.briefId || !input.briefStep || !input.conversationId || input.trackerRunId || input.builderPilot || actorKind !== "owner")
      throw new Error("Invalid specialist approval")
    payload.specialistReceipt = 1
  }
  if (input.conversationId) payload.conversationId = input.conversationId
  if (input.modelReason) payload.modelReason = input.modelReason
  // Single source of truth for mode at runtime: payload.mode. Explicit `input.mode` wins
  // over `explore` so approved `build` briefs never get demoted by per-agent flags.
  if (input.mode || input.explore) {
    payload.mode = resolveRunMode({ mode: input.mode, explore: input.explore })
  }
  if (input.connector) {
    payload.connector = { connection_id: input.connector.connectionId, client_message_id: input.connector.clientMessageId }
  }
  function checkBinding(run: TaskRun | null, runId: string): asserts run is TaskRun {
    if (!run || run.id !== runId || run.workspaceId !== input.workspaceId || run.ownerId !== input.ownerId ||
        run.projectId !== input.projectId || run.agentKey !== input.agentKey || run.target !== input.target ||
        run.actorKind !== actorKind || run.actingAs !== actingAs || run.budgetCents !== input.budgetCents ||
        run.model !== input.model || run.agentId !== input.agentId || run.actorRef !== actorRef ||
        !isDeepStrictEqual(run.payload, payload))
      throw new Error(input.specialist ? "Specialist run binding changed" : "Tinker run binding changed")
  }
  // Scope belongs in the binding, not the key: reusing one approval in
  // another thread or after a project move must conflict, not fund a new run.
  const approval = input.tinkerApproval
  let approvedId: string | undefined
  if (approval) {
    if (!input.tinker || input.trackerRunId || input.builderPilot || input.specialist || input.briefStep ||
        input.connector || actorKind !== "owner" || actingAs !== input.ownerId || actorRef)
      throw Error("Invalid Tinker approval")
    if (approval.lookupOnly) throw Error("Cannot enqueue a receipt lookup")
    approvedId = tinkerApprovalId(input.workspaceId, input.ownerId, approval.id)
    payload.tinker = { ...input.tinker, approvalScope: approval.scope }
  }
  if (input.builderPilot) {
    payload.builderPilot = true
    const context = pilotContext(supabase, { id: input.builderRunId ?? "preflight", ownerId: input.ownerId, workspaceId: input.workspaceId,
      actorKind, actingAs, agentKey: input.agentKey, target: input.target, payload, budgetCents: input.budgetCents })
    if (context.adapter.transactions) {
      if (!input.builderRunId || input.trackerRunId || input.projectId || input.agentId || input.model || actorRef)
        throw Error("Invalid transactional Builder input")
      return fromRow(await writePilot(context, "enroll", {
        scope: context.scope, engine: context.adapter.engine, prompt: input.prompt,
      }))
    }
    if (input.builderRunId) throw Error("Builder transaction client required")
  }
  const { data, error } = await supabase
    .from("task_runs")
    .insert({
      ...(input.trackerRunId ? { id: input.trackerRunId } : {}),
      ...(approvedId ? { id: approvedId } : {}),
      ...(input.specialist ? { id: input.specialist.runId, specialist_fence: input.briefId } : {}),
      workspace_id: input.workspaceId,
      owner_id: input.ownerId,
      project_id: input.projectId,
      agent_id: input.agentId,
      agent_key: input.agentKey,
      target: input.target,
      status: "queued",
      payload,
      model: input.model,
      budget_cents: input.budgetCents,
      acting_as: actingAs,
      actor_kind: actorKind,
      actor_ref: actorRef,
    })
    .select("*")
    .single()
  if (approvedId && error?.code === "23505") {
    const prior = await getRun(supabase, approvedId)
    checkBinding(prior, approvedId)
    return prior
  }
  if (input.specialist && input.briefStep) {
    const { runId, eventId } = input.specialist
    const { events } = input.briefStep
    if (error && error.code !== "23505") throw new Error(`enqueue: ${error.message}`)
    // A retry can repair a missing queue event, but never insert a second task or
    // grant a service-written receipt to an unrelated row sharing the primary key.
    const run = data ? fromRow(data as Record<string, unknown>) : await getRun(supabase, runId)
    checkBinding(run, runId)
    const { error: eventError } = await events.from("task_run_events")
      .insert({ id: eventId, run_id: runId, kind: "queued", data: { target: input.target } })
    if (eventError) {
      // Also covers a lost acknowledgement. Trust only the scoped event on disk.
      const receipt = await supabase.from("task_run_events").select("data").eq("id", eventId)
        .eq("run_id", runId).eq("kind", "queued").maybeSingle()
      if (receipt.error || receipt.data?.data?.target !== input.target) throw new Error("Queue receipt unavailable")
    }
    return run
  }
  if (error || !data) throw new Error(`enqueue: ${error?.message ?? "insert failed"}`)
  const runId = (data as Record<string, unknown>).id as string
  if (input.builderPilot) {
    const run = fromRow(data as Record<string, unknown>)
    const { pin, scope, adapter } = pilotContext(supabase, run)
    await addEvent(supabase, runId, "queued", { target: input.target, builderPin: pin, scope, engine: adapter.engine })
    return run
  }
  if (input.briefStep) {
    await addEvent(input.briefStep.events, runId, "queued", { target: input.target })
    return fromRow(data as Record<string, unknown>)
  }
  try {
    await addEvent(supabase, runId, "queued", { target: input.target })
  } catch (eventErr) {
    // 0005_task_queue.sql makes task_run_events read-only for authenticated users (service-role writes only).
    // After the owner's RLS-checked task_runs insert above succeeds, record the queued event via service role.
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const srk = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !srk) throw eventErr
    const admin = createClient(url, srk, { auth: { persistSession: false, autoRefreshToken: false } })
    await addEvent(admin, runId, "queued", { target: input.target })
  }
  return fromRow(data as Record<string, unknown>)
}

/** Lease the oldest queued run. Expired leases are recovered inside the same call. Null when nothing is queued. */
export async function claimNext(
  admin: SupabaseClient,
  workerId: string,
  leaseSeconds: number = DEFAULT_LEASE_SECONDS,
): Promise<TaskRun | null> {
  const { data, error } = await admin.rpc("claim_task_run", { p_worker: workerId, p_lease_seconds: leaseSeconds })
  if (error) throw new Error(`claim: ${error.message}`)
  const rows = (data ?? []) as Record<string, unknown>[]
  if (rows.length) return fromRow(rows[0])
  const workspace = fixtureWorkspace("dispatch")
  if (!workspace) return null
  const claimed = await admin.rpc("claim_specialist_v1", {
    p_workspace: workspace, p_worker: workerId, p_lease_seconds: leaseSeconds, p_run: null,
  })
  if (claimed.error) throw new Error("Specialist claim unavailable")
  return claimed.data?.length === 1 ? fromRow(claimed.data[0]) : null
}

// Queue rows are editable. Verify the actual assignment, not just the lease
// label, before using provider credentials or attaching a generated document.
function sameTinkerAssignment(run:TaskRun, row:TaskRun) {
  return row.id === run.id && row.workspaceId === run.workspaceId && row.ownerId === run.ownerId &&
    row.projectId === run.projectId && row.agentId === run.agentId && row.agentKey === run.agentKey &&
    row.attempts === run.attempts && row.target === run.target && row.model === run.model &&
    row.budgetCents === run.budgetCents && row.actorKind === run.actorKind && row.actingAs === run.actingAs &&
    row.actorRef === run.actorRef && isDeepStrictEqual(row.payload,run.payload)
}

/** Extend the lease. False when this worker no longer holds the run (lease expired and was taken over). */
export async function heartbeat(
  admin: SupabaseClient,
  runId: string,
  workerId: string,
  leaseSeconds: number = DEFAULT_LEASE_SECONDS,
  attempt?: number,
): Promise<boolean> {
  const until = new Date(Date.now() + leaseSeconds * 1000).toISOString()
  const update = admin
    .from("task_runs")
    .update({ lease_until: until, updated_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("lease_owner", workerId)
    .in("status", ["leased", "running"])
  if (attempt !== undefined) update.eq("attempts", attempt).gt("lease_until", "now")
  const { data, error } = await update.select("id")
  if (error) throw new Error(`heartbeat: ${error.message}`)
  return (data ?? []).length === 1
}

// PostgreSQL xmin identifies this row version, even when a concurrent edit
// leaves updated_at untouched. Read it after the heartbeat (PostgREST cannot
// RETURNING * plus a system column), never persist it across leases, and stop
// before sending if the server cannot expose it.
export async function tinkerLease(admin: SupabaseClient, run: TaskRun, workerId: string) {
  // A previous Vercel tick can live for up to 300 seconds during cutover.
  // Keep a paid dispatch leased past that window: the old worker doesn't
  // know to check for another worker's reservation after a crash.
  if (!await heartbeat(admin, run.id, workerId, 330, run.attempts))
    throw Error("Lease unavailable")
  const { data, error } = await admin.from("task_runs").select("*,xmin")
    .eq("id",run.id).eq("workspace_id",run.workspaceId).eq("owner_id",run.ownerId)
    .eq("lease_owner",workerId).eq("attempts",run.attempts).gt("lease_until","now")
    .eq("status","running").eq("spent_cents",run.spentCents).maybeSingle()
  if (error || !data || !/^[1-9][0-9]{0,9}$/.test(String(data.xmin)) || !sameTinkerAssignment(run,fromRow(data)))
    throw Error("Tinker assignment unavailable")
  return String(data.xmin)
}

export async function markRunning(admin: SupabaseClient, runId: string, workerId: string, attempt?: number): Promise<boolean> {
  let claim = admin
    .from("task_runs")
    .update({ status: "running", updated_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("lease_owner", workerId)
    .eq("status", "leased")
  if (attempt !== undefined) claim = claim.eq("attempts", attempt).gt("lease_until", "now")
  const { data, error } = await claim.select("id")
  if (error) throw new Error(`running: ${error.message}`)
  return (data ?? []).length === 1
}

/** Parks a run until an owner decides on a money action. Clears the lease so no worker holds it. */
export async function parkForApproval(admin: SupabaseClient, runId: string, workerId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("task_runs")
    .update({ status: "awaiting_approval", lease_owner: null, lease_until: null, updated_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("lease_owner", workerId)
    .in("status", ["leased", "running"])
    .select("id")
  if (error) throw new Error(`park: ${error.message}`)
  const parked = (data ?? []).length === 1
  if (parked) await connectorApprovalParked(admin, runId)
  return parked
}

/** Adds spend to the run. Only the current leaseholder can meter it. */
export async function addSpend(admin: SupabaseClient, run: TaskRun, workerId: string, cents: number, version?: string): Promise<number> {
  if (cents <= 0) return run.spentCents
  const next = run.spentCents + cents
  const update = admin
    .from("task_runs")
    .update({ spent_cents: next, updated_at: new Date().toISOString() })
    .eq("id", run.id)
    .eq("lease_owner", workerId)
  if (run.payload.specialistReceipt === 1) update.eq("attempts", run.attempts).gt("lease_until", "now").eq("status","running")
  if (run.payload.tinker) {
    if (!version) throw Error("Tinker lease version required")
    update.eq("xmin",version).eq("attempts", run.attempts).gt("lease_until", "now").eq("status","running")
      .eq("workspace_id", run.workspaceId).eq("owner_id", run.ownerId).eq("spent_cents",run.spentCents)
  }
  const { data, error } = await update.select("spent_cents")
  if (error) throw new Error(`spend: ${error.message}`)
  if ((data ?? []).length !== 1) throw new Error("spend: lease lost")
  return next
}

// A checked Builder result is its own checkpoint. Never save the final debit
// first: a reclaimed lease must not pay for a document we already generated.
// No prompt or HTML in event data or URL filters. The task row, not a separate
// telemetry write, is the source of truth even if the PATCH response is lost.
export async function commitTinkerResult(
  admin: SupabaseClient, run: TaskRun, workerId: string, output: string, cents: number, version: string,
): Promise<boolean> {
  const next = run.spentCents + cents
  if (!version || !output || !run.payload.tinker || !Number.isSafeInteger(cents) || cents < 0 || next > run.budgetCents)
    throw Error("Invalid Tinker settlement")
  const now = new Date().toISOString()
  const update = admin.from("task_runs").update({
    status: "succeeded", output, spent_cents: next, error: null, lease_owner: null, lease_until: null,
    finished_at: now, updated_at: now,
  }).eq("id", run.id).eq("workspace_id", run.workspaceId).eq("owner_id", run.ownerId)
    .eq("xmin",version)
    .eq("agent_key", run.agentKey).eq("model", run.model).eq("target", "cloud")
    .eq("budget_cents", run.budgetCents).eq("spent_cents", run.spentCents)
    .eq("lease_owner", workerId).eq("attempts", run.attempts).gt("lease_until", "now").eq("status", "running")
  const {data,error} = await update.select("*")
  let row: TaskRun | null
  if (error) row = await getRun(admin,run.id)
  else {
    if (data?.length !== 1) return false
    row = fromRow(data[0])
  }
  if (!row || !sameTinkerAssignment(run,row) || row.status !== "succeeded" ||
      row.spentCents !== next || row.output !== output) throw Error("Unconfirmed Tinker settlement")
  await ensureTerminalEvent(admin,row).catch(() => null)
  return true
}

export async function complete(
  admin: SupabaseClient,
  runId: string,
  workerId: string,
  result: { status: "succeeded" | "failed" | "cancelled"; output?: string | null; error?: string | null },
  attempt?: number,
): Promise<boolean> {
  const now = new Date().toISOString()
  const update = admin
    .from("task_runs")
    .update({
      status: result.status,
      output: result.output ?? null,
      error: result.error ?? null,
      lease_owner: null,
      lease_until: null,
      finished_at: now,
      updated_at: now,
    })
    .eq("id", runId)
    .eq("lease_owner", workerId)
    .in("status", ["leased", "running"])
  if (attempt !== undefined) update.eq("attempts", attempt).gt("lease_until", "now")
  const { data, error } = await update.select("*")
  if (error) throw new Error(`complete: ${error.message}`)
  if (data?.length !== 1) return false
  const row = fromRow(data[0])
  await ensureTerminalEvent(admin, row)
  await connectorRunFinished(admin, runId, result)
  return true
}

/** Project only a committed terminal row. A later tick can safely repair a
 * missing specialist event without replaying the connector or the worker. */
export async function ensureTerminalEvent(admin: SupabaseClient, run: TaskRun): Promise<void> {
  if (!["succeeded","failed","cancelled"].includes(run.status) || !run.finishedAt) throw Error("Run is not terminal")
  const kind = run.status === "succeeded" ? EVENT.completed : run.status === "failed" ? EVENT.failed : EVENT.cancelled
  const data = run.error ? { error: run.error } : {}
  if (run.payload.specialistReceipt !== 1) return addEvent(admin, run.id, kind, data)
  const { error } = await admin.from("task_run_events").upsert({
    id: turnKey("response", "specialist-terminal", run.id), run_id: run.id, kind, data,
  }, { ignoreDuplicates: true })
  if (error) throw new Error(`event ${kind}: ${error.message}`)
}

export async function addEvent(
  client: SupabaseClient,
  runId: string,
  kind: string,
  data: Record<string, unknown> = {},
  tinkerSlot?: "brief" | "build" | "repair",
): Promise<void> {
  // The unique event id arbitrates the dispatch across workers. Never upsert:
  // a duplicate or unacknowledged reservation must stop before inference.
  const id = tinkerSlot ? turnKey("request", "tinker-build", runId, tinkerSlot) : undefined
  const { error } = await client.from("task_run_events").insert({ ...(id ? {id} : {}), run_id: runId, kind, data })
  if (error) throw new Error(`event ${kind}: ${error.message}`)
}

export async function getRun(client: SupabaseClient, runId: string): Promise<TaskRun | null> {
  const { data, error } = await client.from("task_runs").select("*").eq("id", runId).maybeSingle()
  if (error) throw new Error(`run: ${error.message}`)
  return data ? fromRow(data as Record<string, unknown>) : null
}

export async function listEvents(client: SupabaseClient, runId: string): Promise<RunEvent[]> {
  const { data, error } = await client
    .from("task_run_events")
    .select("*")
    .eq("run_id", runId)
    .order("created_at", { ascending: true })
    .limit(500)
  if (error) throw new Error(`events: ${error.message}`)
  return (data ?? []).map((r) => eventFromRow(r as Record<string, unknown>))
}

export async function listRuns(client: SupabaseClient, limit = 50): Promise<TaskRun[]> {
  const { data, error } = await client
    .from("task_runs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) throw new Error(`runs: ${error.message}`)
  return (data ?? []).map((r) => fromRow(r as Record<string, unknown>))
}

/**
 * Owner decision on a parked money action. Runs with the owner's session (RLS), so only the owner can decide.
 * Approve re-queues the run; the worker then executes the approved action. Reject cancels the run.
 */
export async function decideApproval(
  supabase: SupabaseClient,
  runId: string,
  decision: "approve" | "reject",
  userId?: string | null,
  pilotAction?: string,
): Promise<{ ok: true; run: TaskRun } | { ok: false; reason: string }> {
  const run = await getRun(supabase, runId)
  // Not-owner is reported as not_found so a run's existence is not revealed to other users.
  if (!run || !canDecideRun(run.ownerId, userId)) return { ok: false, reason: "not_found" }
  const events = await listEvents(supabase, runId)
  const plan = planDecision(run.status, events)
  if (!plan.ok) return { ok: false, reason: plan.reason }
  const actionId = plan.actionId
  if (Object.hasOwn(run.payload, "builderPilot") || events.some(e => e.kind === "queued" && e.data.builderPin)) {
    if (!userId || !pilotAction || pilotAction !== actionId) return { ok: false, reason: "bound_decision_required" }
    if (pilotContext(supabase, run).adapter.transactions) return { ok: false, reason: "bound_decision_required" }
  } else if (pilotAction) return { ok: false, reason: "changed" }

  const now = new Date().toISOString()
  if (decision === "approve") {
    await addEvent(supabase, runId, EVENT.approvalGranted, { actionId, amountCents: plan.amountCents })
    // NOTE: no checkpoint is stashed into the payload here. As built, the money gate is decided
    // BEFORE any model call, so there is no prior output to carry across the approval boundary.
    // Approval-resume works via checkpoint events once checkpoints exist pre-gate; the worker
    // keeps its payload.resume fallback as belt-and-braces for retries re-queued by any path.
    const payload = { ...run.payload }
    const { data, error } = await supabase
      .from("task_runs")
      .update({ status: statusAfterDecision("approve"), payload, updated_at: now })
      .eq("id", runId)
      .eq("status", "awaiting_approval")
      .select("*")
    if (error || !data || data.length !== 1) return { ok: false, reason: "state_changed" }
    return { ok: true, run: fromRow(data[0] as Record<string, unknown>) }
  }
  await addEvent(supabase, runId, EVENT.approvalRejected, { actionId })
  const { data, error } = await supabase
    .from("task_runs")
    .update({ status: statusAfterDecision("reject"), error: "rejected by owner", finished_at: now, updated_at: now })
    .eq("id", runId)
    .eq("status", "awaiting_approval")
    .select("*")
  if (error || !data || data.length !== 1) return { ok: false, reason: "state_changed" }
  await addEvent(supabase, runId, EVENT.cancelled, { reason: "rejected by owner" })
  return { ok: true, run: fromRow(data[0] as Record<string, unknown>) }
}

/** Events for several runs in one query, oldest first. */
export async function listEventsForRuns(client: SupabaseClient, runIds: string[]): Promise<RunEvent[]> {
  if (runIds.length === 0) return []
  const { data, error } = await client
    .from("task_run_events")
    .select("*")
    .in("run_id", runIds)
    .order("created_at", { ascending: true })
    .limit(2000)
  if (error) throw new Error(`events: ${error.message}`)
  return (data ?? []).map((r) => eventFromRow(r as Record<string, unknown>))
}
