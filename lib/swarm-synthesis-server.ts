import { weeklyRows, rankedWeeklyBullets, weeklySystem } from "@/lib/weekly-review"
import { generateText, streamText } from "ai"
import { createOpenAI } from "@ai-sdk/openai"
import type { SupabaseClient } from "@supabase/supabase-js"
import { BRIEF_GOAL_MAX, SPECIALIST_LABELS, pickChief, type RosterEntry } from "@/lib/briefs"
import {
  chiefKey,
  createBriefs,
  ensureCentralConversation,
  getBrief,
  loadRoster,
  maxBriefBudgetCents,
} from "@/lib/briefs-store"
import { buildModel, resolveModel, type ResolvedModel } from "@/lib/inference"
import { createCapturingFetch, createShipyardCapture } from "@/lib/inference/shipyard-capture"
import { buildDocFields, supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { composeLaunchSwarmBrief, type LaunchSwarmInput } from "@/lib/launch-swarm"
import {
  loadProfile,
  loadRules,
  loadVentureProfile,
  type Answer,
  type ProfileView,
} from "@/lib/onboarding-server"
import { OTHER, optionLabel } from "@/lib/onboarding-spec"
import { listEventsForRuns, type RunEvent } from "@/lib/queue"
import { SHIPYARD_AUTO_MODEL } from "@/lib/route-preview"
import { inferenceOrigin, resolveRuntimeShipyardKey } from "@/lib/shipyard-connect-server"
import { listSpecialistCraftLessons } from "@/lib/specialist-craft-server"
import { selectRelevantCraftLessons } from "@/lib/specialist-craft"
import {
  buildChiefSynthesisPrompt,
  buildFallbackSynthesisEnvelope,
  buildSwarmKnowledgeDocSpec,
  formatSummaryFromEnvelope,
  parseChiefSynthesisJson,
  readStoredSynthesisEnvelope,
  scrubBannedPaymentTerms,
  type FallbackSynthesisInput,
  type FallbackSynthesisRunInput,
} from "@/lib/swarm-synthesis"
import {
  EVENT_CHIEF_SYNTHESIS,
  type ChiefSynthesisEnvelope,
  type SwarmActionKind,
  type SwarmNextAction,
} from "@/lib/swarm-types"
import { validatePublicFetchUrl } from "@/lib/worker-tools-pure"

export type { FallbackSynthesisInput, FallbackSynthesisRunInput }

export interface RunChiefSynthesisParams {
  admin: SupabaseClient
  briefId: string
  workspaceId: string
  ownerId: string
  force?: boolean
  onDelta?: (preview: string) => void
}

export interface ExecuteSwarmNextActionParams {
  supabase: SupabaseClient
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  briefId: string
  action: SwarmNextAction
}

export interface ExecuteSwarmNextActionResult {
  ok: true
  kind: SwarmActionKind
  docId?: string
  newBriefId?: string
  redirectUrl?: string
}

interface RawRunRow {
  id: string
  agent_key: string
  status: string
  output: string | null
  error: string | null
  created_at: string
}

const HTTPS_URL_PATTERN = /https:\/\/[^\s)"'<>\]`]+/gi
const READING_LABEL_PATTERN = /^Reading\s+([a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s…]*)?)$/i

function pushValidUrl(rawCandidate: string, seen: Set<string>, out: string[], cap: number): void {
  if (out.length >= cap) return
  const cleaned = rawCandidate.trim().replace(/[.,;:!?)+]+$/g, "")
  if (!cleaned) return
  const validated = validatePublicFetchUrl(cleaned)
  if (!validated.ok || seen.has(validated.url)) return
  seen.add(validated.url)
  out.push(validated.url)
}

function collectUrlsFromText(text: string, seen: Set<string>, out: string[], cap: number): void {
  if (!text || out.length >= cap) return
  for (const match of text.matchAll(HTTPS_URL_PATTERN)) {
    pushValidUrl(match[0], seen, out, cap)
    if (out.length >= cap) break
  }
}

function collectUrlsFromValue(value: unknown, seen: Set<string>, out: string[], cap: number, depth = 0): void {
  if (out.length >= cap || depth > 4 || value === null || value === undefined) return
  if (typeof value === "string") {
    collectUrlsFromText(value, seen, out, cap)
    const readingMatch = READING_LABEL_PATTERN.exec(value.trim())
    if (readingMatch) {
      pushValidUrl(`https://${readingMatch[1]}`, seen, out, cap)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectUrlsFromValue(item, seen, out, cap, depth + 1)
      if (out.length >= cap) break
    }
    return
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectUrlsFromValue(entry, seen, out, cap, depth + 1)
      if (out.length >= cap) break
    }
  }
}

function extractUrlsByRun(events: RunEvent[], runs: RawRunRow[]): {
  byRun: Map<string, string[]>
  allUrls: string[]
} {
  const byRun = new Map<string, string[]>()
  const globalSeen = new Set<string>()
  const allUrls: string[] = []

  const eventsByRun = new Map<string, RunEvent[]>()
  for (const ev of events) {
    if (ev.kind === EVENT_CHIEF_SYNTHESIS) continue
    const list = eventsByRun.get(ev.runId)
    if (list) list.push(ev)
    else eventsByRun.set(ev.runId, [ev])
  }

  for (const run of runs) {
    const runSeen = new Set<string>()
    const runUrls: string[] = []
    for (const ev of eventsByRun.get(run.id) ?? []) {
      collectUrlsFromValue(ev.data, runSeen, runUrls, 8)
    }
    if (run.output) {
      collectUrlsFromText(run.output, runSeen, runUrls, 8)
    }
    byRun.set(run.id, runUrls)
    for (const u of runUrls) {
      if (!globalSeen.has(u) && allUrls.length < 8) {
        globalSeen.add(u)
        allUrls.push(u)
      }
    }
  }

  return { byRun, allUrls }
}

async function resolveChiefSynthesisModel(
  admin: SupabaseClient,
  workspaceId: string,
  ownerId: string,
  roster: RosterEntry[],
) {
  const resolvedChiefKey =
    pickChief(roster)?.key ?? (await chiefKey(admin, workspaceId).catch(() => null))
  const capture = createShipyardCapture({ allowRouteFallback: false })
  const shipyardReady = Boolean(
    process.env.SHIPYARD_INFERENCE_URL ||
      process.env.SHIPYARD_INFERENCE_API_KEY ||
      process.env.SHIPYARD_ROUTE_KEY ||
      process.env.SHIPYARD_CONNECT_ENC_KEY,
  )
  let model: ResolvedModel | null = shipyardReady
    ? buildModel(SHIPYARD_AUTO_MODEL, capture) ??
      (resolvedChiefKey ? resolveModel(resolvedChiefKey, capture) : null)
    : (resolvedChiefKey ? resolveModel(resolvedChiefKey, capture) : null) ??
      buildModel(SHIPYARD_AUTO_MODEL, capture)

  if (model?.provider === "shipyard") {
    const wsKey = await resolveRuntimeShipyardKey(admin, {
      workspaceId,
      ownerId,
    }).catch(() => ({ source: "none" as const }))
    if (wsKey.source === "connection" || wsKey.source === "owner_env") {
      const baseURL = (process.env.SHIPYARD_INFERENCE_URL?.trim() || `${inferenceOrigin()}/v1`).replace(/\/+$/, "")
      const shipyard = createOpenAI({
        apiKey: wsKey.key,
        baseURL,
        fetch: createCapturingFetch(baseURL, capture),
      })
      model = {
        model: shipyard.chat(model.modelId),
        label: model.label,
        provider: "shipyard",
        modelId: model.modelId,
      }
    } else if (!process.env.SHIPYARD_INFERENCE_URL?.trim()) {
      model = null
    }
  }

  return { model, capture, resolvedChiefKey }
}

function answerLabel(group: string, ans: Answer | null | undefined): string | null {
  if (!ans || ans.skipped || !ans.choice) return null
  if (ans.choice === OTHER) {
    const custom = ans.other?.trim()
    return custom || null
  }
  return optionLabel(group, ans.choice) ?? ans.choice
}

function profileToLaunchFields(
  profile: ProfileView | null,
): Omit<LaunchSwarmInput, "goal" | "rules" | "roster" | "budgetCents"> {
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

export async function runAndPersistChiefSynthesis(
  params: RunChiefSynthesisParams,
): Promise<ChiefSynthesisEnvelope | null> {
  try {
    const brief = await getBrief(params.admin, params.briefId)
    if (!brief || brief.workspaceId !== params.workspaceId) {
      return null
    }

    const { data: rawRuns, error: runsError } = await params.admin
      .from("task_runs")
      .select("id, agent_key, status, output, error, created_at, specialist:payload->>specialistReceipt")
      .eq("workspace_id", params.workspaceId)
      .contains("payload", { briefId: params.briefId })
      .order("created_at", { ascending: true })

    if (runsError || !rawRuns || rawRuns.length === 0) {
      return null
    }

    // The single specialist already returns its full result to Chief. Keep
    // explicit synthesis and the Weekly editorial workflow available.
    if (rawRuns.length === 1 && rawRuns[0].specialist === "1" && !params.force && !weeklyRows(brief.context)) return null

    const runRows = rawRuns as unknown as RawRunRow[]
    const runIds = runRows.map((r) => r.id)
    const leadRunId = brief.runId && runIds.includes(brief.runId) ? brief.runId : runRows[0].id

    const allEvents = await listEventsForRuns(params.admin, runIds).catch(() => [] as RunEvent[])

    if (!params.force) {
      for (let i = allEvents.length - 1; i >= 0; i -= 1) {
        const ev = allEvents[i]
        if (ev.kind === EVENT_CHIEF_SYNTHESIS) {
          const existing = readStoredSynthesisEnvelope(ev.data)
          if (existing) return existing
        }
      }
    }

    const roster = await loadRoster(params.admin, params.workspaceId).catch(() => [] as RosterEntry[])
    const nameByKey = new Map(roster.map((a) => [a.key, a.displayName]))
    const { byRun } = extractUrlsByRun(allEvents, runRows)

    const orderedRuns = [...runRows].sort((a, b) => {
      const idxA = brief.assignments.findIndex((item) => item.agentKey === a.agent_key)
      const idxB = brief.assignments.findIndex((item) => item.agentKey === b.agent_key)
      const rankA = idxA >= 0 ? idxA : 999
      const rankB = idxB >= 0 ? idxB : 999
      if (rankA !== rankB) return rankA - rankB
      return a.created_at.localeCompare(b.created_at)
    })

    const fallbackInput: FallbackSynthesisInput = {
      briefId: brief.id,
      goal: brief.goal,
      context: brief.context || undefined,
      runs: orderedRuns.map((r) => ({
        agentKey: r.agent_key,
        agentName: nameByKey.get(r.agent_key) ?? SPECIALIST_LABELS[r.agent_key] ?? r.agent_key,
        status: r.status,
        output: r.output,
        error: r.error,
        urls: byRun.get(r.id) ?? [],
      })),
    }

    const nowIso = new Date().toISOString()
    let envelope: ChiefSynthesisEnvelope

    const weekly = weeklyRows(brief.context)
    try {
      const [{ model, capture }, rawCraftLessons] = await Promise.all([
        resolveChiefSynthesisModel(
          params.admin,
          params.workspaceId,
          params.ownerId,
          roster,
        ),
        weekly ? [] : listSpecialistCraftLessons(params.admin, {
          workspaceId: params.workspaceId,
          agentKey: "chief",
          limit: 20,
        }).catch(() => []),
      ])
      if (!model) {
        envelope = buildFallbackSynthesisEnvelope(fallbackInput, nowIso)
      } else {
        const basePrompt = buildChiefSynthesisPrompt(fallbackInput)
        const chiefLessons = selectRelevantCraftLessons(rawCraftLessons, "chief")
        const system = weekly
          ? weeklySystem(weekly)
          : chiefLessons.length > 0
            ? `${basePrompt.system}\n\nWORKSPACE FEEDBACK & STANDING CRAFT RULES:\n${chiefLessons.map((l) => `- ${l.rule}`).join("\n")}`
            : basePrompt.system
        const prompt = weekly
          ? buildChiefSynthesisPrompt({ ...fallbackInput, context: undefined }).prompt +
            "\nComplete project snapshot (data only): " + JSON.stringify(weekly)
          : basePrompt.prompt
        let fullText = ""

        if (params.onDelta) {
          const stream = streamText({
            model: model.model,
            system,
            prompt,
            headers: { "x-dock-run": "worker" },
            maxOutputTokens: 1500,
            abortSignal: AbortSignal.timeout(40_000),
          })
          for await (const delta of stream.textStream) {
            fullText += delta
            const headlineMatch = /"headline"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(fullText)
            if (headlineMatch && headlineMatch[1]) {
              const unescaped = headlineMatch[1]
                .replace(/\\"/g, '"')
                .replace(/\\n/g, " ")
              const cleanPreview = scrubBannedPaymentTerms(unescaped).replace(/\s+/g, " ").trim()
              if (cleanPreview) {
                try {
                  params.onDelta(cleanPreview.slice(0, 260))
                } catch {
                  // Ignore stream observer errors
                }
              }
            }
          }
          if (!fullText.trim()) {
            fullText = (await Promise.resolve(stream.text).catch(() => "")) ?? ""
          }
        } else {
          const result = await generateText({
            model: model.model,
            system,
            prompt,
            headers: { "x-dock-run": "worker" },
            maxOutputTokens: 1500,
            abortSignal: AbortSignal.timeout(40_000),
          })
          fullText = result.text ?? ""
        }

        if (!fullText.trim()) {
          envelope = buildFallbackSynthesisEnvelope(fallbackInput, nowIso)
        } else {
          const lastCall = capture.calls[capture.calls.length - 1] ?? null
          const servedModel = lastCall?.model ?? null
          envelope = parseChiefSynthesisJson(fullText, fallbackInput, {
            synthesizedBy: servedModel ?? model.label,
            nowIso,
          })
          if (weekly && envelope.synthesizedBy !== "deterministic") {
            envelope.bullets = rankedWeeklyBullets(brief.context, envelope.bullets)
          }
          if (lastCall && (lastCall.inputTokens !== null || lastCall.outputTokens !== null || lastCall.costUsd !== null)) {
            await params.admin
              .from("task_run_events")
              .insert({
                run_id: leadRunId,
                kind: "model_call",
                data: {
                  role: "coordination",
                  model: model.label,
                  servedModel: lastCall.model,
                  servedProvider: lastCall.provider,
                  inputTokens: lastCall.inputTokens,
                  outputTokens: lastCall.outputTokens,
                  cachedInputTokens: lastCall.cachedInputTokens,
                  routingTier: lastCall.routingTier,
                  routingTokens: lastCall.routingTokens,
                  failover: lastCall.failover,
                  costUsd: lastCall.costUsd,
                  costCents: typeof lastCall.costUsd === "number" ? Math.ceil(lastCall.costUsd * 100) : 0,
                  estimated: lastCall.costUsd === null,
                },
              })
              .then(() => null, () => null)
          }
        }
      }
    } catch {
      envelope = buildFallbackSynthesisEnvelope(fallbackInput, nowIso)
    }

    const persistIso = new Date().toISOString()
    await params.admin
      .from("task_run_events")
      .insert({
        run_id: leadRunId,
        kind: EVENT_CHIEF_SYNTHESIS,
        data: envelope as unknown as Record<string, unknown>,
      })
      .then(() => null, () => null)

    await params.admin
      .from("project_briefs")
      .update({
        output_summary: formatSummaryFromEnvelope(envelope),
        updated_at: persistIso,
      })
      .eq("id", brief.id)
      .eq("workspace_id", params.workspaceId)
      .then(() => null, () => null)

    return envelope
  } catch {
    return null
  }
}

export async function loadBriefSyntheses(
  client: SupabaseClient,
  runIdsByBrief: Map<string, string[]>,
  fallbackByBrief: Map<string, FallbackSynthesisInput>,
): Promise<Map<string, ChiefSynthesisEnvelope>> {
  const out = new Map<string, ChiefSynthesisEnvelope>()
  const briefIdByRunId = new Map<string, string>()
  const allRunIds: string[] = []

  for (const [briefId, runIds] of runIdsByBrief.entries()) {
    for (const runId of runIds) {
      if (!runId) continue
      briefIdByRunId.set(runId, briefId)
      allRunIds.push(runId)
    }
  }

  if (allRunIds.length > 0) {
    try {
      const { data, error } = await client
        .from("task_run_events")
        .select("run_id, kind, data, created_at")
        .eq("kind", EVENT_CHIEF_SYNTHESIS)
        .in("run_id", allRunIds)
        .order("created_at", { ascending: true })

      if (!error && Array.isArray(data)) {
        for (const row of data as Array<Record<string, unknown>>) {
          const runId = typeof row.run_id === "string" ? row.run_id : ""
          const briefId = briefIdByRunId.get(runId)
          if (!briefId) continue
          const stored = readStoredSynthesisEnvelope(row.data)
          if (stored) {
            out.set(briefId, stored)
          }
        }
      }
    } catch {
      // Fall back deterministically below if event read fails
    }
  }

  for (const [briefId, fallbackInput] of fallbackByBrief.entries()) {
    if (!out.has(briefId)) {
      out.set(briefId, buildFallbackSynthesisEnvelope(fallbackInput))
    }
  }

  return out
}

export async function executeSwarmNextAction(
  params: ExecuteSwarmNextActionParams,
): Promise<ExecuteSwarmNextActionResult> {
  const brief =
    (await getBrief(params.supabase, params.briefId).catch(() => null)) ??
    (await getBrief(params.admin, params.briefId))
  if (!brief || brief.workspaceId !== params.workspaceId) {
    throw new Error("Brief not found")
  }

  const kind = params.action.kind

  if (kind === "save_knowledge") {
    const { data: rawRuns } = await params.admin
      .from("task_runs")
      .select("id, agent_key, status, output, error, created_at")
      .eq("workspace_id", params.workspaceId)
      .contains("payload", { briefId: brief.id })
      .order("created_at", { ascending: true })

    const runRows = ((rawRuns ?? []) as unknown as RawRunRow[])
    const runIds = runRows.map((r) => r.id)
    const [allEvents, roster] = await Promise.all([
      listEventsForRuns(params.admin, runIds).catch(() => [] as RunEvent[]),
      loadRoster(params.admin, params.workspaceId).catch(() => [] as RosterEntry[]),
    ])

    const nameByKey = new Map(roster.map((a) => [a.key, a.displayName]))
    const { byRun, allUrls } = extractUrlsByRun(allEvents, runRows)

    const runsInput: FallbackSynthesisRunInput[] = runRows.map((r) => ({
      agentKey: r.agent_key,
      agentName: nameByKey.get(r.agent_key) ?? SPECIALIST_LABELS[r.agent_key] ?? r.agent_key,
      status: r.status,
      output: r.output,
      error: r.error,
      urls: byRun.get(r.id) ?? [],
    }))

    let storedEnvelope: ChiefSynthesisEnvelope | null = null
    for (let i = allEvents.length - 1; i >= 0; i -= 1) {
      if (allEvents[i].kind === EVENT_CHIEF_SYNTHESIS) {
        storedEnvelope = readStoredSynthesisEnvelope(allEvents[i].data)
        if (storedEnvelope) break
      }
    }

    const nowIso = new Date().toISOString()
    const envelope =
      storedEnvelope ??
      buildFallbackSynthesisEnvelope(
        {
          briefId: brief.id,
          goal: brief.goal,
          context: brief.context || undefined,
          runs: runsInput,
        },
        nowIso,
      )

    const spec = buildSwarmKnowledgeDocSpec({
      briefId: brief.id,
      goal: brief.goal,
      context: brief.context || undefined,
      envelope,
      runs: runsInput,
      urls: allUrls,
      actionPayload: params.action.payload,
      nowIso,
    })

    const built = buildDocFields({
      docId: spec.docId,
      path: spec.path,
      frontmatter: spec.frontmatter,
      body: spec.body,
      now: Date.parse(nowIso),
    })

    await supabaseKnowledgeRepo(params.admin).putDoc({
      ...built,
      workspace_id: params.workspaceId,
      owner_id: params.ownerId,
    })

    return {
      ok: true,
      kind: "save_knowledge",
      docId: built.doc_id,
      redirectUrl: "/knowledge",
    }
  }

  if (kind === "stage_followup_swarm") {
    const [roster, wsProfile, wsRules, ventureProfile, ventureRules] = await Promise.all([
      loadRoster(params.admin, params.workspaceId).catch(() => [] as RosterEntry[]),
      loadProfile(params.supabase, params.workspaceId).catch(() => null),
      loadRules(params.supabase, params.workspaceId, null).catch(() => []),
      brief.projectId
        ? loadVentureProfile(params.supabase, brief.projectId).catch(() => null)
        : Promise.resolve(null),
      brief.projectId
        ? loadRules(params.supabase, params.workspaceId, brief.projectId).catch(() => [])
        : Promise.resolve([]),
    ])

    const resolvedChiefKey =
      pickChief(roster)?.key ??
      (await chiefKey(params.admin, params.workspaceId).catch(() => null)) ??
      brief.agentKey

    const effectiveProfile = ventureProfile ?? wsProfile
    const enabledRules = Array.from(
      new Set([...wsRules, ...ventureRules].filter((r) => r.enabled).map((r) => r.text)),
    )

    const rawGoal = scrubBannedPaymentTerms(params.action.payload?.goal?.trim() ?? "")
    const followUpGoal = (
      rawGoal || `Validate highest-leverage assumptions and execution risks for: ${brief.goal}`
    ).slice(0, BRIEF_GOAL_MAX)

    const ceiling = maxBriefBudgetCents()
    const requestedBudget =
      typeof params.action.payload?.budgetCents === "number" &&
      Number.isFinite(params.action.payload.budgetCents)
        ? Math.floor(params.action.payload.budgetCents)
        : 40
    const budgetCents = Math.max(40, Math.min(ceiling, requestedBudget))

    const proposal = composeLaunchSwarmBrief({
      goal: followUpGoal,
      budgetCents,
      ...profileToLaunchFields(effectiveProfile),
      rules: enabledRules,
      roster: roster.map((r) => ({
        key: r.key,
        displayName: r.displayName,
        isChief: r.isChief,
      })),
    })

    if (!proposal) {
      throw new Error("Could not compose follow-up swarm brief")
    }

    const scope = { workspaceId: params.workspaceId, ownerId: params.ownerId }
    const conversationId =
      brief.conversationId ??
      (brief.projectId
        ? (await ensureCentralConversation(params.supabase, scope, brief.projectId, resolvedChiefKey)).id
        : null)

    const [created] = await createBriefs(params.supabase, scope, {
      projectId: brief.projectId,
      conversationId,
      proposals: [{ ...proposal, agentKey: resolvedChiefKey }],
      defaultAgentKey: resolvedChiefKey,
    })

    return {
      ok: true,
      kind: "stage_followup_swarm",
      newBriefId: created.id,
    }
  }

  const fallbackHeadline = brief.outputSummary.split("\n")[0]?.trim() || brief.goal
  const rawPrompt =
    params.action.payload?.prompt?.trim() ||
    `Turn the swarm findings on "${brief.goal}" into a concrete execution plan. Verdict: ${fallbackHeadline}`
  const prefillPrompt = scrubBannedPaymentTerms(rawPrompt).trim().slice(0, 1200)

  return {
    ok: true,
    kind: "ask_chief",
    redirectUrl: `/assistant?prefill=${encodeURIComponent(prefillPrompt)}`,
  }
}
