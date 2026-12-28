import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  adminClient,
  currentUser,
  ensureWorkspace,
  loadWorkspaceState,
  sessionClient,
  type WorkspaceState,
} from "@/lib/tenancy"
import { isUuid } from "@/lib/assistant-store"
import {
  loadProfile,
  loadRules,
  loadVentureProfile,
  type Answer,
  type ProfileView,
} from "@/lib/onboarding-server"
import { OTHER, optionLabel } from "@/lib/onboarding-spec"
import {
  BRIEF_GOAL_MAX,
  SPECIALIST_LABELS,
  type Assignment,
  type BriefState,
  type RiskFlag,
} from "@/lib/briefs"
import {
  createBriefs,
  ensureCentralConversation,
  getBrief,
  listBriefsForWorkspace,
  maxBriefBudgetCents,
  type Brief,
} from "@/lib/briefs-store"
import { composeLaunchSwarmBrief, type LaunchSwarmInput } from "@/lib/launch-swarm"
import {
  listEventsForRuns,
  normalizeActorKind,
  normalizeActorRef,
  type RunEvent,
  type TaskRun,
} from "@/lib/queue"
import type { RunStatus, RunTarget } from "@/lib/task-runs"
import type {
  ChiefSynthesisEnvelope,
  SwarmActionKind,
  SwarmNextAction,
} from "@/lib/swarm-types"
import {
  executeSwarmNextAction,
  loadBriefSyntheses,
  runAndPersistChiefSynthesis,
  type FallbackSynthesisInput,
} from "@/lib/swarm-synthesis-server"
import {
  extractSharePathFromEvents,
  mintOrReuseBriefShareToken,
  revokeBriefShareToken,
} from "@/lib/swarm-share-server"
import {
  aggregateEconomicsRollups,
  rollupRunEventsEconomics,
  type EventEconomicsRollup,
} from "@/lib/run-economics"
import { executeQueuedRunById } from "@/lib/worker"

export const dynamic = "force-dynamic"
export const maxDuration = 300

export interface SwarmToolStep {
  tool: string
  label: string
  createdAt: string
}

export interface SwarmRunView {
  id: string
  agentKey: string
  agentName: string
  status: RunStatus
  model: string | null
  servedModel: string | null
  budgetCents: number
  spentCents: number
  output: string | null
  error: string | null
  toolSteps: SwarmToolStep[]
  latestTool: SwarmToolStep | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface SwarmAssignmentView {
  agentKey: string
  agentName: string
  prompt: string
  skills: string[]
}

export interface SwarmBriefView extends Omit<Brief, "assignments"> {
  projectName: string | null
  assignments: SwarmAssignmentView[]
  spentCents: number
  runs: SwarmRunView[]
  synthesis: ChiefSynthesisEnvelope | null
  sharePath: string | null
  economics: EventEconomicsRollup
  chiefCostUsd?: number | null
}

export interface SwarmGetResponse {
  canReviewWork: boolean
  workspaceId: string
  viewerId: string
  chiefName: string | null
  briefs: SwarmBriefView[]
  workspaceEconomics: EventEconomicsRollup
}

type RawRow = Record<string, unknown>

function toTaskRun(r: RawRow): TaskRun {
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

async function authenticate() {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) {
    return { error: NextResponse.json({ error: "Not signed in" }, { status: 401 }) }
  }
  const ws = await ensureWorkspace(supabase, user)
  const state = await loadWorkspaceState(supabase, ws.id)
  return { supabase, userId: user.id, workspaceId: ws.id, canReviewWork: ws.role === "owner", state }
}

function eventDetail(ev: RunEvent): Record<string, unknown> {
  const raw = ev.data ?? {}
  if (raw.detail && typeof raw.detail === "object" && !Array.isArray(raw.detail)) {
    return raw.detail as Record<string, unknown>
  }
  return raw
}

function extractRunEvents(events: RunEvent[]): {
  toolSteps: SwarmToolStep[]
  latestTool: SwarmToolStep | null
  servedModel: string | null
} {
  const toolSteps: SwarmToolStep[] = []
  let servedModel: string | null = null

  for (const ev of events) {
    const detail = eventDetail(ev)
    if (ev.kind === "tool_call") {
      const tool = typeof detail.tool === "string" ? detail.tool.trim() : ""
      const label = typeof detail.label === "string" && detail.label.trim() ? detail.label.trim() : tool
      if (tool || label) {
        toolSteps.push({
          tool: tool || "tool",
          label: label || tool || "tool",
          createdAt: ev.createdAt,
        })
      }
    } else if (ev.kind === "model_call") {
      const served = typeof detail.servedModel === "string" && detail.servedModel.trim() ? detail.servedModel.trim() : null
      const requested = typeof detail.model === "string" && detail.model.trim() ? detail.model.trim() : null
      if (served || requested) {
        servedModel = served ?? requested
      }
    }
  }

  return {
    toolSteps,
    latestTool: toolSteps.length > 0 ? toolSteps[toolSteps.length - 1] : null,
    servedModel,
  }
}

function orderRunsForBrief(runs: SwarmRunView[], assignments: Assignment[]): SwarmRunView[] {
  return [...runs].sort((a, b) => {
    const idxA = assignments.findIndex((item) => item.agentKey === a.agentKey)
    const idxB = assignments.findIndex((item) => item.agentKey === b.agentKey)
    const rankA = idxA >= 0 ? idxA : 999
    const rankB = idxB >= 0 ? idxB : 999
    if (rankA !== rankB) return rankA - rankB
    return a.createdAt.localeCompare(b.createdAt)
  })
}

async function hydrateBriefs(
  supabase: SupabaseClient,
  workspaceId: string,
  state: WorkspaceState,
  briefs: Brief[],
): Promise<SwarmBriefView[]> {
  if (briefs.length === 0) return []

  const briefIds = briefs.map((b) => b.id)
  const briefIdSet = new Set(briefIds)

  const { data: rawRuns, error: runsErr } = await supabase
    .from("task_runs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .in("payload->>briefId", briefIds)
    .order("created_at", { ascending: false })
    .limit(60)
  if (runsErr) throw new Error(`task_runs: ${runsErr.message}`)

  const taskRuns = ((rawRuns ?? []) as unknown as RawRow[])
    .map(toTaskRun)
    .filter((r) => r.workspaceId === workspaceId && typeof r.payload.briefId === "string" && briefIdSet.has(r.payload.briefId))

  const verifiedRunIds = taskRuns.map((r) => r.id)
  let allEvents: RunEvent[] = []
  if (verifiedRunIds.length > 0) {
    const eventsClient =
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? adminClient() : supabase
    allEvents = await listEventsForRuns(eventsClient, verifiedRunIds)
  }

  const eventsByRun = new Map<string, RunEvent[]>()
  for (const ev of allEvents) {
    const list = eventsByRun.get(ev.runId)
    if (list) list.push(ev)
    else eventsByRun.set(ev.runId, [ev])
  }

  const agentNameByKey = new Map(state.agents.map((a) => [a.runtimeAgent, a.displayName]))
  const projectNameById = new Map(state.projects.map((p) => [p.id, p.name]))
  const runsByBrief = new Map<string, SwarmRunView[]>()

  for (const run of taskRuns) {
    const briefId = run.payload.briefId as string
    const { toolSteps, latestTool, servedModel } = extractRunEvents(eventsByRun.get(run.id) ?? [])
    const agentName = agentNameByKey.get(run.agentKey) ?? SPECIALIST_LABELS[run.agentKey] ?? run.agentKey
    const view: SwarmRunView = {
      id: run.id,
      agentKey: run.agentKey,
      agentName,
      status: run.status,
      model: run.model,
      servedModel,
      budgetCents: run.budgetCents,
      spentCents: run.spentCents,
      output: run.output,
      error: run.error,
      toolSteps,
      latestTool,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    }
    const bucket = runsByBrief.get(briefId)
    if (bucket) bucket.push(view)
    else runsByBrief.set(briefId, [view])
  }

  const orderedRunsByBrief = new Map<string, SwarmRunView[]>()
  const runIdsByBrief = new Map<string, string[]>()
  const fallbackByBrief = new Map<string, FallbackSynthesisInput>()

  for (const brief of briefs) {
    const runs = orderRunsForBrief(runsByBrief.get(brief.id) ?? [], brief.assignments)
    orderedRunsByBrief.set(brief.id, runs)
    runIdsByBrief.set(
      brief.id,
      runs.map((r) => r.id),
    )
    if (brief.state === "succeeded" || brief.state === "failed") {
      fallbackByBrief.set(brief.id, {
        briefId: brief.id,
        goal: brief.goal,
        context: brief.context || undefined,
        runs: runs.map((r) => ({
          agentKey: r.agentKey,
          agentName: r.agentName,
          status: r.status,
          output: r.output,
          error: r.error,
        })),
      })
    }
  }

  const synthesisClient =
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
      ? adminClient()
      : supabase
  const synthesisMap = await loadBriefSyntheses(
    synthesisClient,
    runIdsByBrief,
    fallbackByBrief,
  ).catch(() => new Map<string, ChiefSynthesisEnvelope>())

  return briefs.map((brief) => {
    const runs = orderedRunsByBrief.get(brief.id) ?? []
    const briefEvents: RunEvent[] = []
    for (const r of runs) {
      const evs = eventsByRun.get(r.id)
      if (evs) briefEvents.push(...evs)
    }
    const sharePath = extractSharePathFromEvents(briefEvents, brief.id)
    const economics = rollupRunEventsEconomics(briefEvents)
    const chiefCalls = briefEvents.filter(e => e.kind === "model_call" && eventDetail(e).role === "coordination")
    const chiefCostUsd = chiefCalls.length && chiefCalls.every(e => typeof eventDetail(e).costUsd === "number")
      ? chiefCalls.reduce((sum, e) => sum + Number(eventDetail(e).costUsd), 0)
      : null
    const spentCents = runs.reduce((sum, r) => sum + r.spentCents, 0)
    const assignments: SwarmAssignmentView[] = brief.assignments.map((a) => {
      const key = a.agentKey ?? brief.agentKey
      return {
        agentKey: key,
        agentName: agentNameByKey.get(key) ?? SPECIALIST_LABELS[key] ?? key,
        prompt: a.prompt,
        skills: a.skills,
      }
    })
    return {
      ...brief,
      projectName: brief.projectId ? (projectNameById.get(brief.projectId) ?? null) : null,
      assignments,
      riskFlags: brief.riskFlags as RiskFlag[],
      state: brief.state as BriefState,
      spentCents,
      runs,
      synthesis: synthesisMap.get(brief.id) ?? null,
      sharePath,
      economics,
      chiefCostUsd,
    }
  })
}

function answerLabel(group: string, ans: Answer | null | undefined): string | null {
  if (!ans || ans.skipped || !ans.choice) return null
  if (ans.choice === OTHER) {
    const custom = ans.other?.trim()
    return custom || null
  }
  return optionLabel(group, ans.choice) ?? ans.choice
}

function profileFields(profile: ProfileView | null): Omit<LaunchSwarmInput, "goal" | "rules" | "roster" | "budgetCents"> {
  if (!profile) return {}
  const sourceBase = answerLabel("source", profile.source)
  const source =
    sourceBase && profile.source.repo?.trim()
      ? `${sourceBase} (${profile.source.repo.trim()})`
      : sourceBase
  const payment =
    !profile.pricing.skipped && profile.pricing.payment
      ? optionLabel("payment", profile.pricing.payment) ?? profile.pricing.payment
      : null

  return {
    source,
    story: answerLabel("story", profile.story),
    stage: answerLabel("stage", profile.stage),
    direction: answerLabel("direction", profile.direction),
    customer: answerLabel("customer", profile.customer),
    pricing: answerLabel("pricing", profile.pricing),
    payment,
    acquisition: answerLabel("acquisition", profile.acquisition),
  }
}

async function loadLaunchContext(
  supabase: SupabaseClient,
  workspaceId: string,
  state: WorkspaceState,
  projectId: string | null,
): Promise<LaunchSwarmInput> {
  const roster = state.agents.map((a) => ({
    key: a.runtimeAgent,
    displayName: a.displayName,
    isChief: a.kind === "chief_of_staff",
  }))

  if (projectId) {
    const project = state.projects.find((p) => p.id === projectId) ?? null
    const [ventureProfile, wsProfile, wsRules, ventureRules] = await Promise.all([
      loadVentureProfile(supabase, projectId),
      loadProfile(supabase, workspaceId),
      loadRules(supabase, workspaceId, null),
      loadRules(supabase, workspaceId, projectId),
    ])
    const effectiveProfile = ventureProfile ?? wsProfile
    const savedGoal =
      (ventureProfile && !ventureProfile.goalSkipped && ventureProfile.goal?.trim()) ||
      project?.goal?.trim() ||
      ""
    const rules = Array.from(
      new Set([...wsRules, ...ventureRules].filter((r) => r.enabled).map((r) => r.text)),
    )
    return {
      goal: savedGoal,
      ...profileFields(effectiveProfile),
      rules,
      roster,
    }
  }

  const [wsProfile, wsRules] = await Promise.all([
    loadProfile(supabase, workspaceId),
    loadRules(supabase, workspaceId, null),
  ])
  const savedGoal =
    (wsProfile && !wsProfile.goalSkipped && wsProfile.goal?.trim()) ||
    state.building.trim() ||
    state.mainGoal.trim() ||
    ""
  const rules = wsRules.filter((r) => r.enabled).map((r) => r.text)
  return {
    goal: savedGoal,
    ...profileFields(wsProfile),
    rules,
    roster,
  }
}

function parseProjectId(raw: unknown, state: WorkspaceState): { projectId: string | null } | { error: NextResponse } {
  if (raw === undefined || raw === null || raw === "") return { projectId: null }
  if (typeof raw !== "string" || !isUuid(raw.trim())) {
    return { error: NextResponse.json({ error: "Invalid projectId" }, { status: 400 }) }
  }
  const projectId = raw.trim()
  if (!state.projects.some((p) => p.id === projectId)) {
    return { error: NextResponse.json({ error: "Project not found" }, { status: 404 }) }
  }
  return { projectId }
}

export async function GET(request: Request) {
  try {
    const ctx = await authenticate()
    if ("error" in ctx) return ctx.error
    const { supabase, workspaceId, state } = ctx

    const rawProjectId = new URL(request.url).searchParams.get("projectId")
    const parsedProject = parseProjectId(rawProjectId, state)
    if ("error" in parsedProject) return parsedProject.error

    const requested = new URL(request.url).searchParams.get("review")
    if (requested && !isUuid(requested)) return NextResponse.json({ error: "Invalid review" }, { status: 400 })
    const review = requested ? await getBrief(supabase, requested) : null
    if (requested && (!review || review.workspaceId !== workspaceId || review.ownerId !== ctx.userId)) {
      return NextResponse.json({ error: "Review not found" }, { status: 404 })
    }
    const briefs = review ? [review] : await listBriefsForWorkspace(supabase, workspaceId, {
      projectId: parsedProject.projectId,
      limit: 15,
    })
    const hydrated = await hydrateBriefs(supabase, workspaceId, state, briefs)

    const payload: SwarmGetResponse = {
      canReviewWork: ctx.canReviewWork,
      workspaceId,
      viewerId: ctx.userId,
      chiefName: state.chief?.displayName ?? null,
      briefs: hydrated,
      workspaceEconomics: aggregateEconomicsRollups(hydrated.map((b) => b.economics)),
    }
    return NextResponse.json(payload)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load swarm state"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await authenticate()
    if ("error" in ctx) return ctx.error
    const { supabase, userId, workspaceId, state } = ctx

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const action = typeof body?.action === "string" ? body.action : ""

    if (action === "propose-launch") {
      const parsedProject = parseProjectId(body?.projectId, state)
      if ("error" in parsedProject) return parsedProject.error
      const { projectId } = parsedProject

      const existing = await listBriefsForWorkspace(supabase, workspaceId, { projectId, limit: 1 })
      if (existing.length > 0) {
        const [hydrated] = await hydrateBriefs(supabase, workspaceId, state, [existing[0]])
        return NextResponse.json({ ok: true, created: false, brief: hydrated })
      }

      const launchCtx = await loadLaunchContext(supabase, workspaceId, state, projectId)
      const proposal = composeLaunchSwarmBrief(launchCtx)
      if (!proposal) {
        return NextResponse.json({ ok: true, created: false, brief: null })
      }

      const scope = { workspaceId, ownerId: userId }
      const defaultAgentKey = state.chief?.runtimeAgent ?? proposal.agentKey
      const conversationId = projectId
        ? (await ensureCentralConversation(supabase, scope, projectId, defaultAgentKey)).id
        : null

      const [createdBrief] = await createBriefs(supabase, scope, {
        projectId,
        conversationId,
        proposals: [proposal],
        defaultAgentKey,
      })
      const [hydrated] = await hydrateBriefs(supabase, workspaceId, state, [createdBrief])
      return NextResponse.json({ ok: true, created: true, brief: hydrated })
    }

    if (action === "compose") {
      const rawGoal = typeof body?.goal === "string" ? body.goal.trim() : ""
      if (!rawGoal) {
        return NextResponse.json({ error: "Goal is required" }, { status: 400 })
      }
      if (rawGoal.length > BRIEF_GOAL_MAX) {
        return NextResponse.json({ error: `Goal must be ${BRIEF_GOAL_MAX} characters or fewer` }, { status: 400 })
      }

      const parsedProject = parseProjectId(body?.projectId, state)
      if ("error" in parsedProject) return parsedProject.error
      const { projectId } = parsedProject

      const ceiling = maxBriefBudgetCents()
      let budgetCents = Math.min(40, ceiling)
      if (body?.budgetCents !== undefined && body?.budgetCents !== null) {
        if (typeof body.budgetCents !== "number" || !Number.isFinite(body.budgetCents)) {
          return NextResponse.json({ error: "budgetCents must be a finite number" }, { status: 400 })
        }
        budgetCents = Math.max(40, Math.min(ceiling, Math.floor(body.budgetCents)))
      }

      const launchCtx = await loadLaunchContext(supabase, workspaceId, state, projectId)
      const proposal = composeLaunchSwarmBrief({
        ...launchCtx,
        goal: rawGoal,
        budgetCents,
      })
      if (!proposal) {
        return NextResponse.json({ error: "Goal is required" }, { status: 400 })
      }

      const scope = { workspaceId, ownerId: userId }
      const defaultAgentKey = state.chief?.runtimeAgent ?? proposal.agentKey
      const conversationId = projectId
        ? (await ensureCentralConversation(supabase, scope, projectId, defaultAgentKey)).id
        : null

      const [createdBrief] = await createBriefs(supabase, scope, {
        projectId,
        conversationId,
        proposals: [proposal],
        defaultAgentKey,
      })
      const [hydrated] = await hydrateBriefs(supabase, workspaceId, state, [createdBrief])
      return NextResponse.json({ ok: true, created: true, brief: hydrated }, { status: 201 })
    }

    if (action === "work-brief") {
      const briefId = typeof body?.briefId === "string" ? body.briefId.trim() : ""
      if (!briefId || !isUuid(briefId)) {
        return NextResponse.json({ error: "Valid briefId is required" }, { status: 400 })
      }

      const brief = await getBrief(supabase, briefId)
      if (!brief || brief.workspaceId !== workspaceId) {
        return NextResponse.json({ error: "Brief not found" }, { status: 404 })
      }
      if (brief.state !== "approved" && brief.state !== "running") {
        return NextResponse.json({ error: `Brief is ${brief.state}` }, { status: 409 })
      }

      const admin = adminClient()
      const MAX_RUNS = 4
      const deadlineMs = Date.now() + 240_000
      const outcomes: Array<{ runId: string; agentKey: string; outcome: string }> = []
      const attempted = new Set<string>()

      // Only a run whose every upstream run has succeeded is ready. Legacy runs without
      // dependsOnRunIds have no upstream and are immediately ready.
      const dependenciesMet = (payload: Record<string, unknown> | null, statusById: Map<string, string>): boolean => {
        const raw = payload?.dependsOnRunIds
        if (!Array.isArray(raw) || raw.length === 0) return true
        return raw.every((dep) => typeof dep === "string" && statusById.get(dep) === "succeeded")
      }

      // Wave by wave: execute the ready set, then re-read statuses so the next wave becomes ready.
      while (outcomes.length < MAX_RUNS && Date.now() < deadlineMs) {
        const { data: runRows, error: queuedErr } = await admin
          .from("task_runs")
          .select("id, agent_key, status, payload, created_at")
          .eq("workspace_id", workspaceId)
          .contains("payload", { briefId })
          .order("created_at", { ascending: true })
          .limit(20)
        if (queuedErr) throw new Error(`task_runs: ${queuedErr.message}`)

        const rows = (runRows ?? []) as unknown as RawRow[]
        const statusById = new Map<string, string>(rows.map((row) => [row.id as string, row.status as string]))
        const ready = rows.filter((row) => {
          const id = row.id as string
          return row.status === "queued" && !attempted.has(id) && dependenciesMet((row.payload as Record<string, unknown>) ?? null, statusById)
        })
        if (ready.length === 0) break

        const batch = ready.slice(0, MAX_RUNS - outcomes.length)
        for (const row of batch) attempted.add(row.id as string)

        const results = await Promise.all(
          batch.map(async (row): Promise<{ runId: string; agentKey: string; outcome: string } | null> => {
            const runId = row.id as string
            const agentKey = row.agent_key as string
            try {
              const outcome = await executeQueuedRunById(admin, runId)
              if (outcome === "not_found" || outcome === "not_queued_cloud" || outcome === "already_claimed") return null
              return { runId, agentKey, outcome }
            } catch (err) {
              const message = err instanceof Error ? err.message : "worker error"
              return { runId, agentKey, outcome: `error:${message.slice(0, 200)}` }
            }
          }),
        )
        for (const result of results) if (result) outcomes.push(result)
      }

      await runAndPersistChiefSynthesis({
        admin,
        briefId,
        workspaceId,
        ownerId: userId,
      }).catch(() => null)

      return NextResponse.json({ ok: true, worked: outcomes.length, outcomes })
    }

    if (action === "execute-next-action") {
      const briefId = typeof body?.briefId === "string" ? body.briefId.trim() : ""
      if (!briefId || !isUuid(briefId)) {
        return NextResponse.json({ error: "Valid briefId is required" }, { status: 400 })
      }

      const brief = await getBrief(supabase, briefId)
      if (!brief || brief.workspaceId !== workspaceId) {
        return NextResponse.json({ error: "Brief not found" }, { status: 404 })
      }

      const rawAction = body?.nextAction
      if (!rawAction || typeof rawAction !== "object" || Array.isArray(rawAction)) {
        return NextResponse.json({ error: "Valid nextAction is required" }, { status: 400 })
      }

      const actionObj = rawAction as Record<string, unknown>
      const validKinds = new Set<SwarmActionKind>([
        "save_knowledge",
        "stage_followup_swarm",
        "ask_chief",
      ])
      const kind = typeof actionObj.kind === "string" ? (actionObj.kind as SwarmActionKind) : null
      if (!kind || !validKinds.has(kind)) {
        return NextResponse.json({ error: "Invalid nextAction.kind" }, { status: 400 })
      }

      const label = typeof actionObj.label === "string" ? actionObj.label.trim() : ""
      if (!label) {
        return NextResponse.json({ error: "nextAction.label is required" }, { status: 400 })
      }

      const rawPayload = actionObj.payload
      if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
        return NextResponse.json({ error: "nextAction.payload must be an object" }, { status: 400 })
      }

      const nextAction: SwarmNextAction = {
        id:
          typeof actionObj.id === "string" && actionObj.id.trim()
            ? actionObj.id.trim()
            : `act-${kind}`,
        kind,
        label,
        rationale: typeof actionObj.rationale === "string" ? actionObj.rationale : "",
        payload: rawPayload as SwarmNextAction["payload"],
      }

      const result = await executeSwarmNextAction({
        supabase,
        admin: adminClient(),
        workspaceId,
        ownerId: userId,
        briefId,
        action: nextAction,
      })
      return NextResponse.json(result)
    }

    if (action === "share-brief" || action === "unshare-brief") {
      const briefId = typeof body?.briefId === "string" ? body.briefId.trim() : ""
      if (!briefId || !isUuid(briefId)) {
        return NextResponse.json({ error: "Valid briefId is required" }, { status: 400 })
      }
      const brief = await getBrief(supabase, briefId)
      if (!brief || brief.workspaceId !== workspaceId) {
        return NextResponse.json({ error: "Brief not found" }, { status: 404 })
      }
      if (action === "unshare-brief") {
        await revokeBriefShareToken({ admin: adminClient(), workspaceId, briefId })
        return NextResponse.json({ ok: true, sharePath: null })
      }
      if (brief.state !== "succeeded" && brief.state !== "failed") {
        return NextResponse.json(
          { error: "Complete the swarm run before sharing a receipt." },
          { status: 409 },
        )
      }
      const shared = await mintOrReuseBriefShareToken({
        admin: adminClient(),
        workspaceId,
        briefId,
      })
      return NextResponse.json({ ok: true, sharePath: shared.path, token: shared.token })
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Swarm action failed"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
