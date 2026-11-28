import { generateText, stepCountIs, streamText } from "ai"
import { createOpenAI } from "@ai-sdk/openai"
import type { SupabaseClient } from "@supabase/supabase-js"
import { buildModel, collectRunTelemetry, resolveModel, type ResolvedModel } from "@/lib/inference"
import { createCapturingFetch, createShipyardCapture } from "@/lib/inference/shipyard-capture"
import { chiefKey, recordRunOutcome } from "@/lib/briefs-store"
import { captureApprovalPreview } from "@/lib/approval-preview"
import {
  approvalRouteFields,
  previewRoute,
  SHIPYARD_AUTO_MODEL,
  type RouteMessage,
} from "@/lib/route-preview"
import { previewTargetFromRun } from "@/lib/preview-guard"
import { inferenceOrigin, routeKeyForWorkspace } from "@/lib/shipyard-connect-server"
import { buildChiefPrompt, loadProfile, loadRules, loadVentureProfile } from "@/lib/onboarding-server"
import {
  addEvent,
  addSpend,
  claimNext,
  complete,
  DEFAULT_LEASE_SECONDS,
  heartbeat,
  listEvents,
  markRunning,
  parkForApproval,
  type TaskRun,
} from "@/lib/queue"
import {
  canSpend,
  centsFromUsd,
  decideMoneyGate,
  DEFAULT_MONEY_EXECUTORS,
  EVENT,
  executeApprovedAction,
  proposedActionFromPayload,
  resumePlan,
  type MoneyExecutor,
} from "@/lib/task-runs"
import { checkpointData, continuationPrompt } from "@/lib/run-resume"
import { EXPLORE_MODE_INSTRUCTION, PLAN_MODE_INSTRUCTION } from "@/lib/tool-permissions"
import { resolveRunMode } from "@/lib/agent-mode"
import { supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { recordKnowledgeFlag } from "@/lib/knowledge-runtime"
import { loadInjectableSkills as loadInjectableSkillList } from "@/lib/injectable-skills"
import { profile, skillInjectionBlock } from "@/lib/agent-templates"
import { PLAN_GRAPH_INSTRUCTION } from "@/lib/plan-graph"
import { topSkills, type ParsedSkill } from "@/lib/skills-skillmd"
import { buildWorkerTools } from "@/lib/worker-tools"
import { summarizeToolCallLabel } from "@/lib/worker-tools-pure"

export const MAX_WORKER_STEPS = 3

const TOOL_DISCIPLINE_INSTRUCTION =
  "TOOL BUDGET: Run at most 1-2 targeted tool rounds (web_search, webfetch, recall_knowledge) to gather real facts, " +
  "then write your complete structured markdown deliverable in your final response (or via write_deliverable). " +
  "Do not spend your final step issuing more searches."

// ---------------------------------------------------------------------------
// Knowledge factory tool: flag_knowledge
// ---------------------------------------------------------------------------
// The run loop today is a single prompt completion with no tool-calling surface, so this is the
// seam the agent harness will call: it validates the payload with lib/knowledge-flags.ts and writes
// straight through the store (no HTTP, no model choice -- the gateway still owns model routing).
// Registered in lib/tool-permissions.ts: allowed in build mode, denied in plan/explore.
export const FLAG_KNOWLEDGE_TOOL = {
  name: "flag_knowledge",
  description:
    "Flag missing, wrong, or stale knowledge for human review. kind: missing | wrong | stale. " +
    "ref names the concept; suggestedFix proposes replacement text; evidence backs the observation.",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["missing", "wrong", "stale"] },
      ref: { type: "string" },
      suggestedFix: { type: "string" },
      evidence: {},
      runId: { type: "string" },
    },
    required: ["kind"],
  },
} as const

/** Direct store call behind the flag_knowledge tool (service-role client, RLS bypassed by design). */
export async function callFlagKnowledgeTool(
  admin: SupabaseClient,
  input: { workspaceId: string; ownerId: string; payload: unknown; runId?: string | null },
) {
  return recordKnowledgeFlag(supabaseKnowledgeRepo(admin), input)
}

/**
 * Skill descriptions available for prompt injection, loaded from the SKILL.md import
 * store (data/external-skills.json). Shared with home-runs via lib/injectable-skills.ts.
 */
async function loadInjectableSkills(): Promise<ParsedSkill[]> {
  return loadInjectableSkillList().then((skills) =>
    skills.map((s) => ({ ...s, body: "", sourcePath: "external-skills.json" })),
  )
}

// Cloud worker runner (P2). Each tick claims up to N runs and works them in order within a time budget.
// Rules: money actions are gated before any model call; every model call is budget-checked and metered.

/** Per-call estimate used for the budget check before a call. Env-tunable, conservative default. */
export function callEstimateCents(): number {
  const raw = Number(process.env.WORKER_CALL_ESTIMATE_CENTS)
  return Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : 10
}

export type WorkerStreamEvent =
  | { kind: "running"; runId: string; agentKey: string }
  | {
      kind: "tool_step"
      runId: string
      agentKey: string
      tool: string
      label: string
      step: number
      createdAt: string
    }
  | { kind: "text_delta"; runId: string; agentKey: string; preview: string }
  | {
      kind: "finished"
      runId: string
      agentKey: string
      status: "succeeded" | "failed"
      servedModel: string | null
      spentCents: number
      error: string | null
    }

export interface TickOptions {
  workerId: string
  maxRuns: number
  /** Absolute time (ms since epoch) after which no new work starts. */
  deadlineMs: number
  executors?: Record<string, MoneyExecutor>
  onStreamEvent?: (ev: WorkerStreamEvent) => void
}

export type WorkerOptions = TickOptions

const STREAM_PREVIEW_MAX_CHARS = 240
const STREAM_DELTA_THROTTLE_MS = 120

function cleanStreamingPreview(raw: string): string {
  const cleaned = raw
    .replace(/[#*_`>~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (cleaned.length <= STREAM_PREVIEW_MAX_CHARS) return cleaned
  return cleaned.slice(-STREAM_PREVIEW_MAX_CHARS).trimStart()
}

export interface TickSummary {
  claimed: number
  outcomes: Array<{ runId: string; outcome: string }>
}

/** Chief-owned runs get the same prompt the interactive chat uses, built with the service-role client. */
export async function chiefPromptFor(admin: SupabaseClient, run: TaskRun): Promise<string | null> {
  const [profile, rules, venture] = await Promise.all([
    loadProfile(admin, run.workspaceId),
    loadRules(admin, run.workspaceId),
    run.projectId ? loadVentureProfile(admin, run.projectId) : Promise.resolve(null),
  ])
  let project: Parameters<typeof buildChiefPrompt>[2] = null
  if (run.projectId) {
    const { data } = await admin.from("projects").select("name").eq("id", run.projectId).maybeSingle()
    if (data) {
      const projectRules = await loadRules(admin, run.workspaceId, run.projectId)
      project = { name: data.name as string, profile: venture, rules: projectRules }
    }
  }
  return buildChiefPrompt(profile, rules, project)
}

async function finish(
  admin: SupabaseClient,
  run: TaskRun,
  workerId: string,
  status: "succeeded" | "failed" | "cancelled",
  detail: { output?: string | null; error?: string | null },
  stream?: {
    emit: (ev: WorkerStreamEvent) => void
    servedModel?: string | null
  },
): Promise<string> {
  await complete(admin, run.id, workerId, { status, ...detail })
  // Brief-linked runs write their outcome back to the brief, the ledger and the central thread. Never fails the run.
  const briefId = typeof run.payload.briefId === "string" ? run.payload.briefId : null
  if (briefId) {
    await recordRunOutcome(admin, run, briefId, status, detail).catch(() => null)
  }
  if (stream && (status === "succeeded" || status === "failed")) {
    stream.emit({
      kind: "finished",
      runId: run.id,
      agentKey: run.agentKey,
      status,
      servedModel: stream.servedModel ?? null,
      spentCents: run.spentCents,
      error: status === "succeeded" ? null : (detail.error ?? null),
    })
  }
  return status === "succeeded" ? "succeeded" : `${status}:${detail.error ?? ""}`
}

/**
 * Route preview for an approval: which model Jev would pick, and what that call would cost, for the same messages
 * the run would send. Informational only: it never blocks or changes the gate. Never throws.
 */
async function routeForApproval(admin: SupabaseClient, run: TaskRun) {
  try {
    if (run.model !== SHIPYARD_AUTO_MODEL) return approvalRouteFields({ ok: false, reason: "model_chosen" })
    const prompt = typeof run.payload.prompt === "string" ? run.payload.prompt : ""
    if (!prompt.trim()) return approvalRouteFields({ ok: false, reason: "preview_error" })
    const system = run.agentKey === (await chiefKey(admin, run.workspaceId)) ? await chiefPromptFor(admin, run) : null
    const messages: RouteMessage[] = [
      ...(system ? [{ role: "system" as const, content: system }] : []),
      { role: "user" as const, content: prompt },
    ]
    // Workspace connection key first; global SHIPYARD_ROUTE_KEY only when no connection exists.
    const route = await routeKeyForWorkspace(admin, run.workspaceId)
    if (route.source === "error" || route.source === "none") return approvalRouteFields({ ok: false, reason: "not_configured" })
    return approvalRouteFields(await previewRoute(messages, { key: route.key }))
  } catch {
    return approvalRouteFields({ ok: false, reason: "preview_error" })
  }
}

/** Works one claimed run. Returns a short outcome label for the tick summary. */
export async function processRun(admin: SupabaseClient, run: TaskRun, opts: WorkerOptions): Promise<string> {
  const workerId = opts.workerId
  const executors = opts.executors ?? DEFAULT_MONEY_EXECUTORS
  const emitStream = (ev: WorkerStreamEvent) => {
    if (!opts.onStreamEvent) return
    try {
      opts.onStreamEvent(ev)
    } catch {
      // Never let stream listener errors break worker execution.
    }
  }
  if (!(await markRunning(admin, run.id, workerId))) return "lease_lost"
  emitStream({ kind: "running", runId: run.id, agentKey: run.agentKey })
  await addEvent(admin, run.id, EVENT.started, { worker: workerId, attempt: run.attempts })

  // 1. Money gate. Nothing that moves money runs here; only an approved action reaches an executor.
  const events = await listEvents(admin, run.id)
  const gate = decideMoneyGate(proposedActionFromPayload(run.payload), events)
  if (gate.kind === "request_approval") {
    const a = gate.action
    // Preview for the human approver. One capture, bounded to 15s, never blocks the approval: on failure the
    // approval is still created and the card shows the reason. The screenshot never authorises the action.
    const preview = await captureApprovalPreview(admin, {
      ownerId: run.ownerId,
      runId: run.id,
      target: previewTargetFromRun(run.payload, a.destination),
    })
    // Model route preview (Shipyard /v1/route). Bounded to 5s; a failure is stored as routeReason, never blocks.
    const routeFields = await routeForApproval(admin, run)
    await addEvent(admin, run.id, EVENT.approvalRequested, {
      actionId: a.id,
      type: a.type,
      amountCents: a.amountCents ?? null,
      destination: a.destination ?? null,
      description: a.description ?? null,
      // Card fields (approval card in /assistant). Null means unknown; the card never guesses.
      proposal: a.description ?? null,
      target: a.destination ?? null,
      estimatedCents: a.amountCents ?? null,
      budgetCents: run.budgetCents,
      model: run.model,
      modelReason: typeof run.payload.modelReason === "string" ? run.payload.modelReason : null,
      ...routeFields,
      projectId: run.projectId,
      conversationId: typeof run.payload.conversationId === "string" ? run.payload.conversationId : null,
      // Only the capture step sets these. A screenshotUrl supplied by the agent payload is ignored.
      ...(preview.ok
        ? {
            screenshotUrl: preview.screenshotUrl,
            screenshotPath: preview.screenshotPath,
            screenshotExpiresAt: preview.screenshotExpiresAt,
          }
        : { screenshotUrl: null, previewFailed: preview.reason }),
    })
    await parkForApproval(admin, run.id, workerId)
    return "awaiting_approval"
  }
  if (gate.kind === "rejected") return finish(admin, run, workerId, "cancelled", { error: "rejected by owner" })
  if (gate.kind === "execute") {
    try {
      const result = await executeApprovedAction(gate.action, executors)
      await addEvent(admin, run.id, EVENT.actionExecuted, { actionId: gate.action.id, reference: result.reference })
    } catch (error) {
      const message = error instanceof Error ? error.message : "action failed"
      await addEvent(admin, run.id, EVENT.actionFailed, { actionId: gate.action.id, error: message })
      return finish(admin, run, workerId, "failed", { error: message }, { emit: emitStream })
    }
  }

  // 2. Budget. Refuse the call before it is made, not after.
  const estimate = callEstimateCents()
  if (!canSpend(run.spentCents, estimate, run.budgetCents)) {
    await addEvent(admin, run.id, EVENT.budgetRefused, {
      spentCents: run.spentCents,
      estimateCents: estimate,
      budgetCents: run.budgetCents,
    })
    return finish(admin, run, workerId, "failed", { error: "budget" }, { emit: emitStream })
  }

  // 3. Time budget. Do not start a call with too little time left; the lease expires and the next tick retries.
  const remaining = opts.deadlineMs - Date.now()
  if (remaining < 20_000) return "deferred"

  // 4. Model call through the inference layer, metered from the gateway's cost telemetry.
  const capture = createShipyardCapture()
  let model: ResolvedModel | null = run.model ? buildModel(run.model, capture) : resolveModel(run.agentKey, capture)
  if (
    model?.provider === "shipyard" &&
    !process.env.SHIPYARD_INFERENCE_API_KEY &&
    !process.env.SHIPYARD_INFERENCE_URL
  ) {
    const wsKey = await routeKeyForWorkspace(admin, run.workspaceId).catch(() => ({ source: "none" as const }))
    if (wsKey.source === "connection" || wsKey.source === "global") {
      const baseURL = `${inferenceOrigin()}/v1`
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
    }
  }
  if (!model) return finish(admin, run, workerId, "failed", { error: "no model configured" }, { emit: emitStream })
  const prompt = typeof run.payload.prompt === "string" ? run.payload.prompt : ""
  if (!prompt.trim()) return finish(admin, run, workerId, "failed", { error: "empty prompt" }, { emit: emitStream })

  // Resume: a retried run with a checkpoint carries its prior output as continuation context.
  // The event history is the audit trail; nothing extra is logged. Belt-and-braces: a checkpoint
  // stashed in the payload by the approval path is honored when the events have none.
  const plan = resumePlan(run.status, events)
  let snapshot: Record<string, unknown> | null = null
  if (plan.ok && plan.fromStep > 0 && plan.snapshot) {
    snapshot = plan.snapshot
  } else if (plan.ok) {
    const resume = run.payload.resume
    if (resume && typeof resume === "object" && typeof (resume as Record<string, unknown>).output === "string") {
      snapshot = resume as Record<string, unknown>
    }
  }
  const effectivePrompt = snapshot ? continuationPrompt(prompt, snapshot) : prompt

  const system = run.agentKey === (await chiefKey(admin, run.workspaceId)) ? await chiefPromptFor(admin, run) : null

  // Kanban state gates permissions: plan mode forbids file/command tools in the system prompt and
  // marks the output as a plan (enrichment), never a finished deliverable. Explore mode is
  // read-only research. Build mode (the default deliverable path) gets no extra instruction.
  // payload.mode is the single source of truth at runtime (set at enqueue time); column mapping is
  // resolveRunMode's fallback for legacy runs without a mode.
  const mode = resolveRunMode(run.payload)
  const isPlan = mode === "plan"
  const isExplore = mode === "explore"
  const modeInstruction = isPlan ? PLAN_MODE_INSTRUCTION : isExplore ? EXPLORE_MODE_INSTRUCTION : null
  // Skill injection (P7): if the agent's unified profile has skills, match them against the
  // run prompt and inject the top-2 descriptions. Pure enhancement; failures are swallowed.
  let skillBlock: string | null = null
  const agentProfile = profile(run.agentKey)
  if (agentProfile && agentProfile.skills.length > 0 && prompt.trim()) {
    const skills = await loadInjectableSkills()
    skillBlock = skillInjectionBlock(skills, prompt, (s, q, n) => topSkills(s as ParsedSkill[], q, n))
  }
  // Plan mode also asks for a machine-readable plan graph the review card can parse.
  const graphInstruction = isPlan ? PLAN_GRAPH_INSTRUCTION : null
  const systemParts = [system, modeInstruction, graphInstruction]
  if (skillBlock) systemParts.push(`SKILLS RELEVANT TO THIS RUN (descriptions only):\n${skillBlock}`)

  const deliverables: Array<{ title: string; markdown: string }> = []
  let stepIndex = 0
  const tools = buildWorkerTools({
    admin,
    workspaceId: run.workspaceId,
    ownerId: run.ownerId,
    runId: run.id,
    mode,
    onDeliverable: (d) => {
      deliverables.push(d)
    },
    callFlagKnowledge: callFlagKnowledgeTool,
    recordEvent: (kind, data) => addEvent(admin, run.id, kind, data),
  })
  const hasTools = Object.keys(tools).length > 0
  if (hasTools) systemParts.push(TOOL_DISCIPLINE_INSTRUCTION)
  const finalSystem = systemParts.filter(Boolean).join("\n\n") || null

  const handleStepFinish = async (step: {
    toolCalls?: ReadonlyArray<{ toolName: string }>
  }) => {
    await heartbeat(admin, run.id, workerId, DEFAULT_LEASE_SECONDS).catch(() => null)
    for (const tc of step.toolCalls ?? []) {
      const tcRecord = tc as unknown as Record<string, unknown>
      const rawArgs = "input" in tcRecord ? tcRecord.input : tcRecord.args
      const label = summarizeToolCallLabel(tc.toolName, rawArgs)
      const currentStep = ++stepIndex
      const createdAt = new Date().toISOString()
      emitStream({
        kind: "tool_step",
        runId: run.id,
        agentKey: run.agentKey,
        tool: tc.toolName,
        label,
        step: currentStep,
        createdAt,
      })
      await addEvent(admin, run.id, EVENT.toolCall, {
        tool: tc.toolName,
        label,
        step: currentStep,
      }).catch(() => null)
    }
  }

  const consumeTextStreamThrottled = async (textStream: AsyncIterable<string>): Promise<string> => {
    let rolling = ""
    let lastEmitMs = 0
    let lastPreview = ""
    for await (const chunk of textStream) {
      rolling += chunk
      const now = Date.now()
      if (now - lastEmitMs >= STREAM_DELTA_THROTTLE_MS) {
        const preview = cleanStreamingPreview(rolling)
        if (preview && preview !== lastPreview) {
          lastEmitMs = now
          lastPreview = preview
          emitStream({ kind: "text_delta", runId: run.id, agentKey: run.agentKey, preview })
        }
      }
    }
    const finalPreview = cleanStreamingPreview(rolling)
    if (finalPreview && finalPreview !== lastPreview) {
      emitStream({ kind: "text_delta", runId: run.id, agentKey: run.agentKey, preview: finalPreview })
    }
    return rolling
  }

  await heartbeat(admin, run.id, workerId, DEFAULT_LEASE_SECONDS)
  try {
    type TelemetrySteps = Parameters<typeof collectRunTelemetry>[0]
    type StepWithToolResults = TelemetrySteps[number] & {
      toolResults?: ReadonlyArray<{ toolName: string }>
    }

    let primarySteps: StepWithToolResults[]
    let primaryText: string

    if (opts.onStreamEvent) {
      const streamResult = streamText({
        model: model.model,
        prompt: effectivePrompt,
        maxOutputTokens: 1200,
        headers: { "x-dock-run": "worker" },
        ...(finalSystem ? { system: finalSystem } : {}),
        ...(hasTools ? { tools, stopWhen: stepCountIs(MAX_WORKER_STEPS) } : {}),
        onStepFinish: (step) => handleStepFinish(step),
        abortSignal: AbortSignal.timeout(Math.min(remaining, 150_000)),
      })
      const streamedRolling = await consumeTextStreamThrottled(streamResult.textStream)
      const [resolvedSteps, resolvedText] = await Promise.all([
        streamResult.steps,
        streamResult.text,
        streamResult.response,
      ])
      primarySteps = [...resolvedSteps] as StepWithToolResults[]
      primaryText = resolvedText || streamedRolling
    } else {
      const result = await generateText({
        model: model.model,
        prompt: effectivePrompt,
        maxOutputTokens: 1200,
        headers: { "x-dock-run": "worker" },
        ...(finalSystem ? { system: finalSystem } : {}),
        ...(hasTools ? { tools, stopWhen: stepCountIs(MAX_WORKER_STEPS) } : {}),
        onStepFinish: (step) => handleStepFinish(step),
        abortSignal: AbortSignal.timeout(Math.min(remaining, 150_000)),
      })
      primarySteps = [...result.steps] as StepWithToolResults[]
      primaryText = result.text ?? ""
    }

    let allSteps: TelemetrySteps = [...primarySteps]
    let finalOutput =
      deliverables.length > 0
        ? deliverables.map((d) => `## ${d.title}\n\n${d.markdown}`).join("\n\n")
        : primaryText

    if (deliverables.length === 0 && finalOutput.trim().length < 200 && primarySteps.length > 0) {
      const evidenceBlocks: string[] = []
      for (const step of primarySteps) {
        for (const tr of step.toolResults ?? []) {
          const trRecord = tr as unknown as Record<string, unknown>
          const rawOut = "output" in trRecord ? trRecord.output : trRecord.result
          const serialized = typeof rawOut === "string" ? rawOut : JSON.stringify(rawOut ?? null)
          evidenceBlocks.push(`[${tr.toolName}] ${serialized.slice(0, 2200)}`)
        }
      }
      if (evidenceBlocks.length > 0) {
        await heartbeat(admin, run.id, workerId, DEFAULT_LEASE_SECONDS).catch(() => null)
        const evidenceText = evidenceBlocks.join("\n\n").slice(0, 12_000)
        const synthPrompt =
          `${effectivePrompt}\n\n---\nLIVE TOOL FINDINGS GATHERED:\n${evidenceText}\n\n---\n` +
          "Using the live tool findings above, write your complete structured markdown deliverable now. Do not ask to run more tools."

        if (opts.onStreamEvent) {
          const synthStream = streamText({
            model: model.model,
            headers: { "x-dock-run": "worker" },
            ...(finalSystem ? { system: finalSystem } : {}),
            prompt: synthPrompt,
            maxOutputTokens: 1200,
            abortSignal: AbortSignal.timeout(90_000),
          })
          const synthRolling = await consumeTextStreamThrottled(synthStream.textStream)
          const [synthSteps, synthText] = await Promise.all([
            synthStream.steps,
            synthStream.text,
            synthStream.response,
          ])
          allSteps = [...allSteps, ...synthSteps]
          const resolvedSynth = (synthText || synthRolling).trim()
          if (resolvedSynth.length > 0) {
            finalOutput = synthText || synthRolling
          }
        } else {
          const synth = await generateText({
            model: model.model,
            headers: { "x-dock-run": "worker" },
            ...(finalSystem ? { system: finalSystem } : {}),
            prompt: synthPrompt,
            maxOutputTokens: 1200,
            abortSignal: AbortSignal.timeout(90_000),
          })
          allSteps = [...allSteps, ...synth.steps]
          if ((synth.text ?? "").trim().length > 0) {
            finalOutput = synth.text
          }
        }
      }
    }

    const telemetry = collectRunTelemetry(allSteps, capture)
    // The model the gateway actually served (x-shipyard-model header, read by the capture). Null if not Shipyard.
    const served = capture.calls[capture.calls.length - 1]
    const effectiveServedModel = served?.model ?? model.label ?? null
    const reportedCents = centsFromUsd(telemetry?.costUsd)
    // Unknown cost (e.g. BYO-key providers report none) is charged the estimate, so the cap still bites.
    const costCents = reportedCents ?? estimate
    await addEvent(admin, run.id, EVENT.modelCall, {
      model: model.label,
      servedModel: served?.model ?? null,
      servedProvider: served?.provider ?? null,
      inputTokens: telemetry?.inputTokens ?? null,
      outputTokens: telemetry?.outputTokens ?? null,
      costCents,
      estimated: reportedCents === null,
    })
    if (reportedCents === null) await addEvent(admin, run.id, EVENT.costUnknown, { chargedCents: costCents })
    await addSpend(admin, run, workerId, costCents)
    // Plan mode: the output is enrichment on the task, not a finished deliverable.
    if (isPlan) {
      const { error: payloadError } = await admin
        .from("task_runs")
        .update({ payload: { ...run.payload, mode: "plan", planOutput: true }, updated_at: new Date().toISOString() })
        .eq("id", run.id)
      // Never fails the run: the output is already stored.
      void payloadError
    } else if (isExplore) {
      // Explore mode: mark the payload so the audit trail shows the run was read-only research.
      const { error: payloadError } = await admin
        .from("task_runs")
        .update({ payload: { ...run.payload, mode: "explore" }, updated_at: new Date().toISOString() })
        .eq("id", run.id)
      void payloadError
    }
    // Checkpoint BEFORE finishing: if the run is retried (lease loss, retry after failure),
    // resumePlan reads this and the next attempt continues from the prior output.
    // Wrapped as { step, snapshot } so resumePlan's step/snapshot shape matches.
    await addEvent(admin, run.id, EVENT.checkpoint, {
      step: 1,
      snapshot: checkpointData(finalOutput, run.spentCents + costCents),
    })
    return finish(
      admin,
      { ...run, spentCents: run.spentCents + costCents },
      workerId,
      "succeeded",
      { output: finalOutput },
      { emit: emitStream, servedModel: effectiveServedModel },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : "model call failed"
    const lastServed = capture.calls[capture.calls.length - 1]
    // Checkpoint on the failure path too: a retried run resumes from this event. The failed
    // call carries no partial output we can rely on, so store an empty-output snapshot with
    // the run's spend so the retry at least resumes the ledger state (fromStep > 0).
    await addEvent(admin, run.id, EVENT.checkpoint, {
      step: 1,
      snapshot: checkpointData("", run.spentCents),
    })
    return finish(
      admin,
      run,
      workerId,
      "failed",
      { error: message.slice(0, 1000) },
      { emit: emitStream, servedModel: lastServed?.model ?? model.label ?? null },
    )
  }
}

/** Claims and works runs until the batch is full, the queue is empty, or the deadline passes. */
export async function runTick(admin: SupabaseClient, opts: TickOptions): Promise<TickSummary> {
  const summary: TickSummary = { claimed: 0, outcomes: [] }
  while (summary.claimed < opts.maxRuns && Date.now() < opts.deadlineMs - 20_000) {
    const run = await claimNext(admin, opts.workerId, DEFAULT_LEASE_SECONDS)
    if (!run) break
    summary.claimed += 1
    try {
      const outcome = await processRun(admin, run, opts)
      summary.outcomes.push({ runId: run.id, outcome })
    } catch (error) {
      const message = error instanceof Error ? error.message : "worker error"
      summary.outcomes.push({ runId: run.id, outcome: `error:${message.slice(0, 200)}` })
      await complete(admin, run.id, opts.workerId, { status: "failed", error: message.slice(0, 1000) }).catch(() => null)
    }
  }
  return summary
}
