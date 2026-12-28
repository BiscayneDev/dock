import { fixtureWorkspace } from "./specialist-fixture.ts"
import { turnKey } from "./chief-turn.ts"
import type { SupabaseClient } from "@supabase/supabase-js"
import { delivery } from "./artifact-thread.ts"
import { enqueueRun, getRun, ensureTerminalEvent, type TaskRun } from "@/lib/queue"
import { topoWaves } from "@/lib/swarm-dag"
import { resolveModelRef } from "@/lib/inference"
import { SHIPYARD_AUTO_MODEL } from "@/lib/route-preview"
import {
  canApprove,
  canCancel,
  BRIEF_STATES,
  MAX_ASSIGNMENTS,
  checkMonthlyCap,
  composeSwarmSynthesis,
  monthStartIso,
  pickChief,
  SPECIALIST_LABELS,
  type RosterEntry,
  composeRunPrompt,
  outcomeForRun,
  type Assignment,
  assignmentRunPrompt,
  type BriefProposal,
  type BriefState,
  type LedgerKind,
  type RiskFlag,
} from "@/lib/briefs"

// Ordinary brief writes use the session client. Fixture-only specialist reservation
// and outcome repair use the service after validating the owner and source.

export interface Brief {
  id: string
  workspaceId: string
  ownerId: string
  projectId: string | null
  conversationId: string | null
  runId: string | null
  agentKey: string
  goal: string
  context: string
  deliverables: string[]
  budgetCents: number
  assignments: Assignment[]
  riskFlags: RiskFlag[]
  state: BriefState
  outputSummary: string
  error: string | null
  createdAt: string
  updatedAt: string
  decidedAt: string | null
  finishedAt: string | null
}

export interface LedgerEntry {
  id: string
  projectId: string | null
  briefId: string | null
  runId: string | null
  kind: LedgerKind
  agentKey: string
  summary: string
  costCents: number | null
  createdAt: string
}

const BRIEF_COLS =
  "id, workspace_id, owner_id, project_id, conversation_id, run_id, agent_key, goal, context, deliverables, budget_cents, assignments, risk_flags, state, output_summary, error, created_at, updated_at, decided_at, finished_at"

type Row = Record<string, unknown>

function toBrief(r: Row): Brief {
  return {
    id: r.id as string,
    workspaceId: r.workspace_id as string,
    ownerId: r.owner_id as string,
    projectId: (r.project_id as string | null) ?? null,
    conversationId: (r.conversation_id as string | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    agentKey: r.agent_key as string,
    goal: r.goal as string,
    context: (r.context as string) ?? "",
    deliverables: (r.deliverables as string[]) ?? [],
    budgetCents: r.budget_cents as number,
    assignments: ((r.assignments as Assignment[]) ?? []) as Assignment[],
    riskFlags: ((r.risk_flags as RiskFlag[]) ?? []) as RiskFlag[],
    state: r.state as BriefState,
    outputSummary: (r.output_summary as string) ?? "",
    error: (r.error as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    decidedAt: (r.decided_at as string | null) ?? null,
    finishedAt: (r.finished_at as string | null) ?? null,
  }
}

function toLedger(r: Row): LedgerEntry {
  return {
    id: r.id as string,
    projectId: (r.project_id as string | null) ?? null,
    briefId: (r.brief_id as string | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    kind: r.kind as LedgerKind,
    agentKey: r.agent_key as string,
    summary: r.summary as string,
    costCents: (r.cost_cents as number | null) ?? null,
    createdAt: r.created_at as string,
  }
}

export interface Scope {
  workspaceId: string
  ownerId: string
}

async function writeLedger(
  client: SupabaseClient,
  scope: Scope,
  entry: { projectId: string | null; briefId: string | null; runId: string | null; kind: LedgerKind; agentKey: string; summary: string; costCents?: number | null; id?: string },
): Promise<void> {
  const { error } = await client.from("ledger_entries").insert({
    ...(entry.id && { id: entry.id }),
    workspace_id: scope.workspaceId,
    owner_id: scope.ownerId,
    project_id: entry.projectId,
    brief_id: entry.briefId,
    run_id: entry.runId,
    kind: entry.kind,
    agent_key: entry.agentKey,
    summary: entry.summary.slice(0, 500),
    cost_cents: entry.costCents ?? null,
  })
  if (entry.id && error?.code === "23505") {
    const { data, error: readError } = await client.from("ledger_entries")
      .select("run_id, project_id, agent_key, cost_cents").eq("id", entry.id).eq("workspace_id", scope.workspaceId)
      .eq("owner_id", scope.ownerId).eq("brief_id", entry.briefId).eq("kind", entry.kind).maybeSingle()
    if (!readError && data && data.run_id === entry.runId && data.project_id === entry.projectId &&
        data.agent_key === entry.agentKey && data.cost_cents === (entry.costCents ?? null)) return
  }
  if (error) throw new Error(`ledger: ${error.message}`)
}

/**
 * The one central conversation for a project. Find it or create it. The project's name is its title.
 * Legacy multi-thread rows are left alone; new work always lands in the central thread.
 */
export async function ensureCentralConversation(
  client: SupabaseClient,
  scope: Scope,
  projectId: string,
  agentKey: string,
): Promise<{ id: string }> {
  const { data: existing, error: findError } = await client
    .from("conversations")
    .select("id")
    .eq("workspace_id", scope.workspaceId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()
  if (findError) throw new Error(`conversations: ${findError.message}`)
  if (existing) return { id: existing.id as string }

  const { data: project } = await client.from("projects").select("name").eq("id", projectId).maybeSingle()
  const { data, error } = await client
    .from("conversations")
    .insert({
      workspace_id: scope.workspaceId,
      owner_id: scope.ownerId,
      project_id: projectId,
      title: ((project?.name as string | undefined) ?? "Project").slice(0, 200),
      agent: agentKey,
    })
    .select("id")
    .single()
  if (error || !data) throw new Error(`conversations: ${error?.message ?? "insert failed"}`)
  return { id: data.id as string }
}

/** Stores proposals from one assistant reply or swarm composer. Each becomes a `proposed` brief plus a ledger line. */
export async function createBriefs(
  client: SupabaseClient,
  scope: Scope,
  input: { projectId: string | null; conversationId: string | null; proposals: BriefProposal[]; defaultAgentKey: string; revisionId?: string; turnBriefId?: string },
): Promise<Brief[]> {
  if (input.turnBriefId && (input.proposals.length !== 1 || input.revisionId || !input.conversationId)) {
    throw new Error("A conversation turn can stage only one proposal.")
  }
  const out: Brief[] = []
  for (const p of input.proposals) {
    const { data, error } = await client
      .from("project_briefs")
      .insert({
        ...(input.turnBriefId && { id: input.turnBriefId }),
        ...(input.revisionId ? {id:input.revisionId} : {}),
        workspace_id: scope.workspaceId,
        owner_id: scope.ownerId,
        project_id: input.projectId,
        conversation_id: input.conversationId,
        agent_key: p.assignments[0]?.agentKey ?? p.agentKey ?? input.defaultAgentKey,
        goal: p.goal,
        context: p.context,
        deliverables: p.deliverables,
        assignments: p.assignments.map((a) => ({
          agentKey: a.agentKey ?? p.agentKey ?? input.defaultAgentKey,
          prompt: a.prompt,
          skills: a.skills,
          ...(a.id ? { id: a.id } : {}),
          ...(a.dependsOn && a.dependsOn.length > 0 ? { dependsOn: a.dependsOn } : {}),
          ...(a.requiresProposal ? { requiresProposal: true } : {}),
          ...(a.landingBinding && typeof a.landingBinding === "object" && !Array.isArray(a.landingBinding)
            ? { landingBinding: a.landingBinding }
            : {}),
        })),
        budget_cents: p.budgetCents,
        risk_flags: p.riskFlags,
        state: "proposed",
      })
      .select(BRIEF_COLS)
      .single()
    if (input.turnBriefId && error?.code === "23505") {
      const prior = await recoverTurnBrief(client, scope, input, input.turnBriefId)
      if (prior) return [prior]
    }
    if (error || !data) throw new Error(`briefs: ${error?.message ?? "insert failed"}`)
    const brief = toBrief(data as unknown as Row)
    await writeLedger(client, scope, {
      ...(input.turnBriefId && { id: turnKey("ledger", brief.id) }),
      projectId: input.projectId,
      briefId: brief.id,
      runId: null,
      kind: "brief_proposed",
      agentKey: brief.agentKey,
      summary: brief.goal,
    })
    out.push(brief)
  }
  return out
}

/** A lost insert acknowledgement or interrupted ledger write is repairable on replay.
 * Never update a proposal, including one that the owner already decided. */
export async function recoverTurnBrief(
  client: SupabaseClient, scope: Scope,
  thread: { projectId: string | null; conversationId: string | null }, id: string,
): Promise<Brief | null> {
  const brief = await getBrief(client, id)
  if (!brief) return null
  if (brief.ownerId !== scope.ownerId || brief.workspaceId !== scope.workspaceId ||
      brief.conversationId !== thread.conversationId || brief.projectId !== thread.projectId) {
    throw new Error("The proposed brief does not belong to this turn.")
  }
  await writeLedger(client, scope, {
    id: turnKey("ledger", brief.id), projectId: brief.projectId, briefId: id, runId: null,
    kind: "brief_proposed", agentKey: brief.agentKey, summary: brief.goal,
  })
  return brief
}

export async function getBrief(client: SupabaseClient, id: string): Promise<Brief | null> {
  const { data, error } = await client.from("project_briefs").select(BRIEF_COLS).eq("id", id).maybeSingle()
  if (error) throw new Error(`briefs: ${error.message}`)
  return data ? toBrief(data as unknown as Row) : null
}

/** Read a single founder-referenced brief, never a recent/approximate match.
 * The session client and all four predicates are required. The caller must
 * separately validate the current owned Chief conversation and founder intent. */
export async function readReferencedBrief(
  client: SupabaseClient, scope: Scope,
  thread: { conversationId: string; projectId: string | null }, id: string,
) {
  const query = client.from("project_briefs")
    .select("id,workspace_id,owner_id,project_id,conversation_id,agent_key,goal,context,deliverables,budget_cents,assignments,risk_flags,state")
    .eq("id", id).eq("workspace_id", scope.workspaceId).eq("owner_id", scope.ownerId)
    .eq("conversation_id", thread.conversationId)
  const { data, error } = await (thread.projectId ? query.eq("project_id", thread.projectId) : query.is("project_id", null)).maybeSingle()
  if (error) throw Error("Could not load the referenced brief.")
  if (!data || data.id !== id || data.workspace_id !== scope.workspaceId ||
      data.owner_id !== scope.ownerId || data.conversation_id !== thread.conversationId ||
      data.project_id !== thread.projectId) return null
  // Only the reviewable plan; no run data, receipts, secrets, or opaque
  // assignment bindings. Preserve actual assignment text as reference data.
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === "string")
  if (!Array.isArray(data.assignments) || data.assignments.length > MAX_ASSIGNMENTS ||
      !strings(data.deliverables) || !strings(data.risk_flags) || !BRIEF_STATES.includes(data.state) ||
      typeof data.agent_key !== "string" || typeof data.goal !== "string" || typeof data.context !== "string" ||
      !Number.isSafeInteger(data.budget_cents)) throw Error("Invalid referenced brief.")
  const assignments = data.assignments.map((a: Assignment) => {
    if (!a || typeof a.agentKey !== "string" || typeof a.prompt !== "string" || !strings(a.skills) ||
        (a.id !== undefined && typeof a.id !== "string") ||
        (a.dependsOn !== undefined && !strings(a.dependsOn)) ||
        (a.requiresProposal !== undefined && typeof a.requiresProposal !== "boolean")) throw Error("Invalid referenced assignment.")
    return { agentKey: a.agentKey, prompt: a.prompt, skills: a.skills, id: a.id,
      dependsOn: a.dependsOn, requiresProposal: a.requiresProposal }
  })
  const reference = JSON.stringify({
    id: data.id, state: data.state, agentKey: data.agent_key, goal: data.goal, context: data.context,
    deliverables: data.deliverables, budgetCents: data.budget_cents, riskFlags: data.risk_flags, assignments,
  })
  // Refuse pathological records rather than silently omitting requirements.
  if (reference.length > 40000) throw Error("Referenced brief is too large.")
  return { state: data.state as BriefState, reference }
}

export async function listBriefsForProject(client: SupabaseClient, projectId: string, limit = 50): Promise<Brief[]> {
  const { data, error } = await client
    .from("project_briefs")
    .select(BRIEF_COLS)
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) throw new Error(`briefs: ${error.message}`)
  return ((data ?? []) as unknown as Row[]).map(toBrief)
}

export async function listBriefsForWorkspace(
  client: SupabaseClient,
  workspaceId: string,
  opts: { projectId?: string | null; limit?: number } = {},
): Promise<Brief[]> {
  const limit = opts.limit ?? 15
  let query = client
    .from("project_briefs")
    .select(BRIEF_COLS)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit)
  if (opts.projectId) {
    query = query.eq("project_id", opts.projectId)
  }
  const { data, error } = await query
  if (error) throw new Error(`briefs: ${error.message}`)
  return ((data ?? []) as unknown as Row[]).map(toBrief)
}

export async function listLedger(client: SupabaseClient, projectId: string, limit = 100): Promise<LedgerEntry[]> {
  const { data, error } = await client
    .from("ledger_entries")
    .select("id, project_id, brief_id, run_id, kind, agent_key, summary, cost_cents, created_at")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) throw new Error(`ledger: ${error.message}`)
  return ((data ?? []) as unknown as Row[]).map(toLedger)
}

export class BriefConflictError extends Error {}
export class CapExceededError extends Error {}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`

export interface ProjectSpend {
  capCents: number | null
  /** Cost of finished runs this month (ledger). */
  spentCents: number
  /** Budgets of approved and running briefs this month. */
  reservedCents: number
  periodStart: string
}

/** Cap, spend and reservations for one project in the current UTC month. */
export async function getProjectSpend(client: SupabaseClient, projectId: string, now: Date): Promise<ProjectSpend> {
  const periodStart = monthStartIso(now)
  const { data: project, error: projectError } = await client
    .from("projects")
    .select("monthly_spend_cap_cents")
    .eq("id", projectId)
    .maybeSingle()
  if (projectError) throw new Error(`projects: ${projectError.message}`)
  const capCents = (project?.monthly_spend_cap_cents as number | null | undefined) ?? null

  const { data: spendRows, error: spendError } = await client
    .from("ledger_entries")
    .select("cost_cents")
    .eq("project_id", projectId)
    .in("kind", ["run_succeeded", "run_failed"])
    .gte("created_at", periodStart)
  if (spendError) throw new Error(`ledger: ${spendError.message}`)
  const spentCents = ((spendRows ?? []) as Array<{ cost_cents: number | null }>).reduce((t, r) => t + (r.cost_cents ?? 0), 0)

  const { data: reservedRows, error: reservedError } = await client
    .from("project_briefs")
    .select("budget_cents")
    .eq("project_id", projectId)
    .in("state", ["approved", "running"])
  if (reservedError) throw new Error(`briefs: ${reservedError.message}`)
  const reservedCents = ((reservedRows ?? []) as Array<{ budget_cents: number }>).reduce((t, r) => t + r.budget_cents, 0)

  return { capCents, spentCents, reservedCents, periodStart }
}

/** Owner sets or clears the monthly cap. Caller validates the value first (validateCapCents). */
export async function setProjectCap(client: SupabaseClient, projectId: string, capCents: number | null): Promise<void> {
  const { data, error } = await client
    .from("projects")
    .update({ monthly_spend_cap_cents: capCents })
    .eq("id", projectId)
    .select("id")
  if (error) throw new Error(`projects: ${error.message}`)
  if (!data || data.length === 0) throw new Error("not_found")
}

function specialistRunId(scope: Scope, briefId: string) {
  return turnKey("request", "brief-approval-v1", scope.workspaceId, scope.ownerId, briefId)
}

/** Membership RLS is broader than the active owner and project for this operation. */
async function checkApprovalScope(client: SupabaseClient, scope: Scope, brief: Brief) {
  if (brief.ownerId !== scope.ownerId || brief.workspaceId !== scope.workspaceId) throw new Error("not_found")
  if (brief.projectId) {
    const project = await client.from("projects").select("id")
      .eq("workspace_id", scope.workspaceId).eq("id", brief.projectId).maybeSingle()
    if (project.error) throw new Error("Project unavailable")
    if (!project.data) throw new Error("not_found")
  }
  if (brief.conversationId) {
    const thread = await client.from("conversations").select("project_id")
      .eq("workspace_id", scope.workspaceId).eq("owner_id", scope.ownerId).eq("id", brief.conversationId).maybeSingle()
    if (thread.error) throw new Error("Conversation unavailable")
    if (!thread.data || thread.data.project_id !== brief.projectId) throw new Error("not_found")
  }
}

/**
 * Reserve the budget before checking the cap. For one specialist, decided_at
 * is the point of no return. Only an undecided reservation can be released.
 * After commitment a retry repairs the same run, receipts and link in order.
 */
export async function approveBrief(
  client: SupabaseClient,
  scope: Scope,
  briefId: string,
  maxBudgetCents: number,
  events: SupabaseClient,
): Promise<{ brief: Brief; runs: TaskRun[]; replayed?: boolean }> {
  const current = await getBrief(client, briefId)
  if (!current) throw new Error("not_found")
  await checkApprovalScope(client, scope, current)
  const runId = specialistRunId(scope, current.id)
  const optIn = fixtureWorkspace("enroll") === scope.workspaceId && process.env.DOCK_TEST_SPECIALIST_BRIEF === briefId
  let single = optIn && !!current.conversationId && current.assignments.length === 1
  // Resume a previously fenced approval even after enrollment closes. A
  // legacy interrupted approval must never silently become a specialist.
  if (current.state !== "proposed") {
    single = current.runId === runId
    if (!current.runId && current.state === "approved") {
      const pending = await events.from("project_briefs").select("specialist_fence")
        .eq("id", briefId).eq("owner_id", scope.ownerId).eq("workspace_id", scope.workspaceId).maybeSingle()
      single = !pending.error && pending.data?.specialist_fence === runId
    }
  }
  const writer = single ? events : client
  async function replay(brief: Brief) {
    if (!single || brief.runId !== runId || !["running", "succeeded", "failed"].includes(brief.state))
      throw new BriefConflictError(`brief is ${brief.state}`)
    const run = await getRun(client, runId)
    if (!run || run.ownerId !== scope.ownerId || run.workspaceId !== scope.workspaceId ||
        run.projectId !== brief.projectId || run.payload.briefId !== brief.id || run.payload.specialistReceipt !== 1 ||
        (run.payload.conversationId ?? null) !== brief.conversationId)
      throw new BriefConflictError("Run binding changed")
    return { brief, runs: [run], replayed: true }
  }
  if (!canApprove(current.state) && !(single && current.state === "approved" && !current.runId))
    return replay(current)

  // One run per assignment. Each gets an equal share of the brief's budget, so the total never exceeds the cap.
  const total = Math.min(current.budgetCents, maxBudgetCents)
  const assignments = current.assignments.length > 0 ? current.assignments : [{ agentKey: current.agentKey, prompt: composeRunPrompt({ goal: current.goal, context: current.context, deliverables: current.deliverables, budgetCents: total, riskFlags: current.riskFlags }), skills: [] }]
  const share = Math.max(1, Math.floor(total / assignments.length))
  // Stable step ids: explicit ids win, otherwise s1..sn in assignment order.
  const stepAssignments = assignments.map((a, index) => ({
    id: a.id ?? `s${index + 1}`,
    agentKey: a.agentKey ?? current.agentKey,
    dependsOn: a.dependsOn ?? [],
  }))
  const dag = topoWaves(stepAssignments)
  if (dag.errors.length > 0) throw new Error(`brief dependency error: ${dag.errors[0]}`)

  if (total < assignments.length) throw new CapExceededError("Insufficient budget for this assignment count")
  const shipyardReady = Boolean(
    process.env.SHIPYARD_INFERENCE_URL || process.env.SHIPYARD_INFERENCE_API_KEY ||
    process.env.SHIPYARD_ROUTE_KEY || process.env.SHIPYARD_CONNECT_ENC_KEY,
  )
  const fallback = shipyardReady ? SHIPYARD_AUTO_MODEL : resolveModelRef(current.agentKey)
  const models = stepAssignments.map(({ agentKey }) => {
    const model = resolveModelRef(agentKey) ?? fallback
    if (!model) throw new Error(`No model configured for ${agentKey}`)
    return model
  })

  // Do not adopt a legacy partial approval or insert a second run alongside it.
  const committed = current.state === "approved" && !!current.decidedAt
  let repairingRun = false
  if (single) {
    const existing = await client.from("task_runs").select("id").eq("workspace_id", scope.workspaceId)
      .contains("payload", { briefId }).limit(2)
    if (existing.error) throw new Error("Run lookup failed")
    if (existing.data?.length) {
      if (!committed || existing.data.length !== 1 || existing.data[0].id !== runId)
        throw new BriefConflictError("This brief already has a run")
      repairingRun = true
    }
  }
  const update = (fields: Row) => writer.from("project_briefs").update(fields)
    .eq("id", briefId).eq("workspace_id", scope.workspaceId).eq("owner_id", scope.ownerId).is("run_id", null)
  let reservation = current.updatedAt
  if (current.state === "proposed" && single) {
    const {data, error} = await events.rpc("reserve_specialist_v1", {p_run: runId, p_snapshot: current})
    if (error) throw new Error("Specialist reservation unavailable")
    if (!data) throw new BriefConflictError("Approval changed. Reload the brief.")
    reservation = data
  } else if (current.state === "proposed") {
    const now = new Date().toISOString()
    const { data, error } = await update({ state: "approved", decided_at: now, updated_at: now })
      .eq("state","proposed").eq("updated_at",current.updatedAt).select("updated_at").maybeSingle()
    if (error) throw new Error(`briefs: ${error.message}`)
    if (!data) throw new BriefConflictError("brief was already decided")
    reservation = data.updated_at
  }
  // Old interrupted approvals could have decided_at set before the cap check.
  // Recheck before inserting any missing run, without rolling back a committed decision.
  if (!repairingRun) {
    const pending = (fields: Row) => {
      const query = update(fields).eq("state", "approved").eq("updated_at", reservation)
      return single ? query.is("decided_at", null) : query
    }
    try {
      if (current.projectId) {
        const spend = await getProjectSpend(client, current.projectId, new Date())
        const check = checkMonthlyCap(spend)
        if (!check.ok) throw new CapExceededError(
          `Monthly cap of ${money(check.capCents ?? 0)} would be exceeded: ${money(spend.spentCents)} spent and ${money(spend.reservedCents)} reserved this month.`,
        )
      }
      await checkApprovalScope(client, scope, current)
    } catch (error) {
      if (!committed) await pending({ state: "proposed", ...(single && { specialist_fence: null }), decided_at: null, updated_at: new Date().toISOString() })
      throw error
    }
    if (single && !committed) {
      const { data, error } = await pending({ decided_at: new Date().toISOString() }).select("id").maybeSingle()
      if (error) throw new Error(`briefs: ${error.message}`)
      if (!data) throw new BriefConflictError("Approval changed. Reload the brief.")
    }
  }

  // Insert runs in dependency order (roots first) so each dependent can reference upstream run ids.
  const runs: TaskRun[] = []
  try {
    const runIdByStepId = new Map<string, string>()
    for (const node of dag.waves.flat()) {
      const a = assignments[node.index]
      const agentKey = a.agentKey ?? current.agentKey
      const dependsOnStepIds = stepAssignments[node.index].dependsOn.filter(id => runIdByStepId.has(id))
      const run = await enqueueRun(writer, {
        workspaceId: scope.workspaceId,
        ownerId: scope.ownerId,
        projectId: current.projectId,
        agentId: null,
        agentKey,
        target: "cloud",
        prompt: assignmentRunPrompt(a, share, current.riskFlags),
        model: models[node.index],
        budgetCents: share,
        briefId: current.id,
        conversationId: single ? current.conversationId : null,
        mode: "build",
        briefStep: {
          events,
          stepId: node.id,
          dependsOnStepIds,
          dependsOnRunIds: dependsOnStepIds.map(id => runIdByStepId.get(id) as string),
          requiresProposal: a.requiresProposal,
          landingBinding: a.landingBinding && typeof a.landingBinding === "object" && !Array.isArray(a.landingBinding)
            ? a.landingBinding : undefined,
        },
        specialist: single ? { runId, eventId: turnKey("ledger", "queued", runId) } : undefined,
      })
      runs.push(run)
      runIdByStepId.set(node.id, run.id)
    }
  } catch (error) {
    if (single) throw error // The run may already be leased. Never restore an approved request to proposed.
    // Existing swarm cancellation path.
    if (runs.length > 0) {
      await client
        .from("task_runs")
        .update({ status: "cancelled", error: "task approval did not complete", finished_at: new Date().toISOString() })
        .in("id", runs.map((r) => r.id))
        .eq("status", "queued")
    }
    await client.from("project_briefs").update({ state: "proposed", decided_at: null }).eq("id", briefId)
    throw error
  }

  const started = (run: TaskRun) => writeLedger(writer, scope, {
    id: single ? turnKey("ledger", "run_started", run.id) : undefined,
    projectId: current.projectId,
    briefId: current.id,
    runId: run.id,
    kind: "run_started",
    agentKey: run.agentKey,
    summary: `Delegated: ${current.goal}`,
  })
  if (single) await started(runs[0])
  const { data: updated, error: linkError } = await update({
    state: "running", run_id: runs[0].id, updated_at: new Date().toISOString(),
  }).eq("state", "approved").select(BRIEF_COLS).maybeSingle()
  if (linkError) throw new Error(`briefs: ${linkError.message}`)
  if (!updated) {
    const latest = await getBrief(client, briefId)
    if (!latest) throw new Error("not_found")
    await checkApprovalScope(client, scope, latest)
    return replay(latest)
  }
  if (!single) for (const run of runs) await started(run)
  const linked = toBrief(updated as unknown as Row)
  const [run] = runs
  if (single && (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled")) {
    // A worker can finish while the approval response or back-link is lost.
    // Repair through the normal outcome hook without scheduling execution again.
    await recordRunOutcome(events, run, briefId, run.status, { output: run.output, error: run.error })
    const latest = await getBrief(client, briefId)
    if (!latest) throw new Error("not_found")
    await checkApprovalScope(client, scope, latest)
    return { brief: latest, runs, replayed: true }
  }
  return { brief: linked, runs }
}

export async function cancelBrief(client: SupabaseClient, scope: Scope, briefId: string): Promise<Brief> {
  const current = await getBrief(client, briefId)
  if (!current) throw new Error("not_found")
  if (!canCancel(current.state)) throw new BriefConflictError(`brief is ${current.state}`)
  const { data, error } = await client
    .from("project_briefs")
    .update({ state: "cancelled", decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", briefId)
    .eq("state", "proposed")
    .select(BRIEF_COLS)
    .maybeSingle()
  if (error) throw new Error(`briefs: ${error.message}`)
  if (!data) throw new BriefConflictError("brief was already decided")
  await writeLedger(client, scope, {
    projectId: current.projectId,
    briefId: current.id,
    runId: null,
    kind: "brief_cancelled",
    agentKey: current.agentKey,
    summary: current.goal,
  })
  return toBrief(data as unknown as Row)
}

// The terminal task row is authoritative. Write the brief state last so that a
// process dying between PostgREST requests leaves a discoverable repair target.
async function projectSpecialistResult(admin: SupabaseClient, brief: Brief, run: TaskRun): Promise<boolean> {
  const { status, finishedAt, workspaceId, ownerId, projectId, agentKey, spentCents } = run
  const { conversationId, id: briefId } = brief
  if ((status !== "succeeded" && status !== "failed" && status !== "cancelled") || !finishedAt ||
      run.payload.specialistReceipt !== 1 || run.payload.briefId !== briefId ||
      (run.payload.conversationId ?? null) !== conversationId || brief.runId !== run.id ||
      run.id !== specialistRunId({ workspaceId, ownerId }, briefId) ||
      run.actorKind !== "owner" || run.actingAs !== ownerId || run.target !== "cloud" ||
      run.payload.mode !== "build" || !brief.decidedAt || brief.state !== "running" || brief.assignments.length > 1 ||
      (brief.assignments[0]?.agentKey ?? brief.agentKey) !== agentKey ||
      brief.projectId !== projectId) return false
  await checkApprovalScope(admin, { workspaceId, ownerId }, brief)
  const proof = await admin.rpc("specialist_authorized_v1", { p_run: run.id, p_worker: null, p_attempt: null })
  if (proof.error || proof.data !== true) return false
  await ensureTerminalEvent(admin, run)
  const { ledgerKind, briefState } = outcomeForRun(status)
  const stop = status === "succeeded" ? null : run.error || status
  const content = stop ? `The run stopped: ${stop}` : run.output?.trim() || "Finished with no output."
  const artifact = stop ? null : delivery(content, [])
  const summary = artifact ? artifact.title : content
  await writeLedger(admin, { workspaceId, ownerId }, {
    id: turnKey("ledger", "specialist-result", run.id),
    projectId, briefId, runId: run.id, agentKey, kind: ledgerKind, costCents: spentCents,
    summary: stop ? `${brief.goal}: ${stop}` : summary.split("\n", 1)[0],
  })
  if (conversationId) {
    // One result is also the saved version. Retain the full checked fence so
    // Artifact Review can load it without a second message or central thread.
    const artifactId = turnKey("response", "specialist-artifact", run.id)
    const id = turnKey("response", "specialist-result", run.id)
    const role = artifact ? "assistant" : "agent"
    const meta = {
      kind: "result", briefId, runId: run.id, projectId, status, spentCents,
      ...(artifact && {
        artifactId, artifactTitle: artifact.title, artifactVersion: 1,
        ...(brief.assignments[0]?.landingBinding && { landingBinding: brief.assignments[0].landingBinding }),
      }),
    }
    const { error } = await admin.from("messages").insert({
      id, conversation_id: conversationId, agent: agentKey, role, content, meta,
    })
    if (error?.code === "23505") {
      const { data, error: readError } = await admin.from("messages").select("content")
        .eq("id", id).eq("conversation_id", conversationId).eq("agent", agentKey).eq("role", role)
        .contains("meta", meta).maybeSingle()
      if (readError || data?.content !== content) throw error
    } else if (error) throw error
    if (artifact) {
      const { error: eventError } = await admin.from("task_run_events").upsert({
        id: turnKey("response", "specialist-delivery", run.id),
        run_id: run.id, kind: "artifact_delivered", data: { artifactId, title: artifact.title },
      }, { ignoreDuplicates: true })
      if (eventError) throw eventError
    }
    // Preserve newer Chief activity and the originating conversation agent.
    const touch = admin.from("conversations")
      .update({ updated_at: finishedAt, preview: summary.slice(0, 160) })
      .eq("id", conversationId).eq("owner_id", ownerId).eq("workspace_id", workspaceId)
      .lt("updated_at", finishedAt)
    const { error: updateError } = await (projectId ? touch.eq("project_id", projectId) : touch.is("project_id", null))
    if (updateError) throw updateError
  }
  const settle = admin.from("project_briefs").update({
    state: briefState, output_summary: summary.slice(0, 2000), error: stop?.slice(0, 1000) ?? null,
    finished_at: finishedAt, updated_at: new Date().toISOString(),
  }).eq("id", briefId).eq("run_id", run.id).eq("state", "running")
    .eq("owner_id", ownerId).eq("workspace_id", workspaceId)
  if (projectId) settle.eq("project_id", projectId)
  else settle.is("project_id", null)
  if (conversationId) settle.eq("conversation_id", conversationId)
  else settle.is("conversation_id", null)
  const { data, error } = await settle.select("id")
  if (error) throw error
  return data.length === 1
}

// Service-role only. Query the existing run link, not all terminal history.
// A failed projection cannot enqueue a run, repeat inference or add spend.
export async function repairRunOutcomes(admin: SupabaseClient, limit = 20): Promise<number> {
  const { data, error } = await admin.from("project_briefs")
    .select("id,run_id,task_runs!inner(id)").eq("state", "running")
    .in("task_runs.status", ["succeeded", "failed", "cancelled"])
    .eq("task_runs.payload->>specialistReceipt", "1")
    .order("updated_at").limit(Math.min(100, Math.max(0, limit)))
  if (error) throw error
  let repaired = 0
  for (const row of data) {
    try {
      const [brief, run] = await Promise.all([getBrief(admin, row.id), getRun(admin, row.run_id)])
      if (brief && run && await projectSpecialistResult(admin, brief, run)) repaired++
    } catch {
      // Leave this brief running for retry. Continue repairing unrelated runs.
    }
  }
  return repaired
}

/** Service-role worker hook. Legacy swarms retain their per-agent synthesis. */
export async function recordRunOutcome(
  admin: SupabaseClient,
  run: { id: string; workspaceId: string; ownerId: string; projectId: string | null; agentKey: string; spentCents: number },
  briefId: string,
  status: "succeeded" | "failed" | "cancelled",
  detail: { output?: string | null; error?: string | null },
): Promise<void> {
  try {
    const [brief, stored] = await Promise.all([getBrief(admin, briefId), getRun(admin, run.id)])
    if (!brief || !stored || stored.payload.briefId !== briefId ||
        stored.ownerId !== run.ownerId || stored.workspaceId !== run.workspaceId ||
        stored.projectId !== run.projectId || stored.agentKey !== run.agentKey) return
    const expected = specialistRunId(brief, briefId)
    if (stored.payload.specialistReceipt !== undefined || run.id === expected || brief.runId === expected) {
      await projectSpecialistResult(admin, brief, stored)
      return
    }
    const { ledgerKind } = outcomeForRun(status)
    const summary = (detail.output ?? "").trim().slice(0, 2000)
    const scope = { workspaceId: run.workspaceId, ownerId: run.ownerId }

    // This subagent's outcome: its own ledger line and its own result message in the thread.
    await writeLedger(admin, scope, {
      projectId: run.projectId,
      briefId,
      runId: run.id,
      kind: ledgerKind,
      agentKey: run.agentKey,
      summary:
        status === "succeeded"
          ? summary.split("\n")[0] || brief.goal
          : `${brief.goal}: ${detail.error ?? status}`,
      costCents: run.spentCents,
    })
    if (brief.conversationId) {
      const content = status === "succeeded" ? summary || "Finished with no output." : `The run stopped: ${detail.error ?? status}.`
      await admin.from("messages").insert({
        conversation_id: brief.conversationId,
        role: "agent",
        content,
        agent: run.agentKey,
        meta: { kind: "result", briefId, runId: run.id },
      })
      await admin.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", brief.conversationId)
    }

    // The task settles only when every run it spawned has finished.
    const { data: runRows, error } = await admin
      .from("task_runs")
      .select("id, agent_key, status, output, error, payload")
      .contains("payload", { briefId })
      .order("created_at", { ascending: true })
    if (error) return
    const rows = (runRows ?? []) as Array<{
      id: string
      agent_key: string
      status: string
      output: string | null
      error: string | null
      payload: Record<string, unknown> | null
    }>

    // A terminal failure blocks every transitive downstream run of this brief: cancel the queued
    // ones with a clear reason and a task_run_event. Best-effort; never throws into the worker.
    if (status !== "succeeded") {
      try {
        const rowById = new Map(rows.map((r) => [r.id, r]))
        const failedStepId =
          typeof rowById.get(run.id)?.payload?.stepId === "string"
            ? (rowById.get(run.id)?.payload?.stepId as string)
            : run.id
        const blockedError = `blocked: upstream ${run.agentKey} (${failedStepId}) failed`

        const dependents = new Map<string, string[]>()
        for (const row of rows) {
          const deps = Array.isArray(row.payload?.dependsOnRunIds) ? row.payload?.dependsOnRunIds : []
          for (const dep of deps) {
            if (typeof dep !== "string") continue
            const list = dependents.get(dep)
            if (list) list.push(row.id)
            else dependents.set(dep, [row.id])
          }
        }

        const seen = new Set<string>([run.id])
        const queue: string[] = [run.id]
        const toCancel: string[] = []
        while (queue.length > 0) {
          const current = queue.shift() as string
          for (const childId of dependents.get(current) ?? []) {
            if (seen.has(childId)) continue
            seen.add(childId)
            queue.push(childId)
            if (rowById.get(childId)?.status === "queued") toCancel.push(childId)
          }
        }

        if (toCancel.length > 0) {
          const now = new Date().toISOString()
          const { error: cancelError } = await admin
            .from("task_runs")
            .update({ status: "cancelled", error: blockedError, finished_at: now, updated_at: now })
            .in("id", toCancel)
            .eq("status", "queued")
          if (!cancelError) {
            await admin.from("task_run_events").insert(
              toCancel.map((runId) => ({
                run_id: runId,
                kind: "cancelled",
                data: {
                  reason: "blocked_upstream_failed",
                  upstreamRunId: run.id,
                  upstreamStepId: failedStepId,
                  upstreamAgentKey: run.agentKey,
                },
              })),
            )
            for (const runId of toCancel) {
              const row = rowById.get(runId)
              if (row) {
                row.status = "cancelled"
                row.error = blockedError
              }
            }
          }
        }
      } catch {
        // Blocking dependents must never throw back into the worker.
      }
    }

    const terminal = new Set(["succeeded", "failed", "cancelled"])
    if (rows.length === 0 || !rows.every((r) => terminal.has(r.status))) return

    const roster = await loadRoster(admin, run.workspaceId).catch(() => [] as RosterEntry[])
    const nameByKey = new Map(roster.map((a) => [a.key, a.displayName]))
    const { summary: synthesisSummary, fullMarkdown } = composeSwarmSynthesis(
      brief.goal,
      rows.map((r) => ({
        agentKey: r.agent_key,
        agentName: nameByKey.get(r.agent_key) ?? SPECIALIST_LABELS[r.agent_key] ?? r.agent_key,
        status: r.status,
        output: r.output,
        error: r.error,
      })),
    )

    const allSucceeded = rows.every((r) => r.status === "succeeded")
    const now = new Date().toISOString()
    const { data: settled } = await admin
      .from("project_briefs")
      .update({
        state: allSucceeded ? "succeeded" : "failed",
        output_summary: synthesisSummary.slice(0, 2000),
        error: allSucceeded ? null : "one or more subagents did not finish",
        finished_at: now,
        updated_at: now,
      })
      .eq("id", briefId)
      .in("state", ["approved", "running"])
      .select("id")

    if (settled && settled.length > 0 && rows.length > 1 && brief.conversationId) {
      const synthesisAgent = (await chiefKey(admin, run.workspaceId).catch(() => null)) ?? brief.agentKey
      await admin.from("messages").insert({
        conversation_id: brief.conversationId,
        role: "agent",
        agent: synthesisAgent,
        content: fullMarkdown,
        meta: { kind: "swarm_synthesis", briefId },
      })
      await admin.from("conversations").update({ updated_at: now }).eq("id", brief.conversationId)
    }
  } catch {
    // Outcome recording must never throw back into the worker.
  }
}

/** Hard ceiling on any brief's budget. Same env knob the run queue uses. */
export function maxBriefBudgetCents(): number {
  const raw = Number(process.env.WORKER_MAX_BUDGET_CENTS)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 2000
}

/** Workspace agents the owner can address with @mention: display name and the runtime key chat uses. */
export async function loadRoster(client: SupabaseClient, workspaceId: string): Promise<RosterEntry[]> {
  const { data, error } = await client
    .from("agents")
    .select("runtime_agent, display_name, kind")
    .eq("workspace_id", workspaceId)
  if (error) throw new Error(`agents: ${error.message}`)
  return ((data ?? []) as Array<{ runtime_agent: string; display_name: string; kind: string }>).map((a) => ({
    key: a.runtime_agent,
    displayName: a.display_name,
    isChief: a.kind === "chief_of_staff",
  }))
}

/** The chief's runtime key for a workspace. Null when the workspace has no agents yet. */
export async function chiefKey(client: SupabaseClient, workspaceId: string): Promise<string | null> {
  return pickChief(await loadRoster(client, workspaceId))?.key ?? null
}
