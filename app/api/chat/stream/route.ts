import {checkReply} from "@/lib/beacon-quality"
import { prepareBeacon } from "@/lib/beacon-server"
import { createUIMessageStream, createUIMessageStreamResponse, generateText } from "ai"
import { createOpenAI } from "@ai-sdk/openai"
import { createHash, randomUUID } from "crypto"
import { after } from "next/server"
import { runtime } from "@/lib/runtime"
import {
  buildModel,
  collectRunTelemetry,
  inferenceStream,
  listConfiguredProviders,
  parseModelRef,
  resolveModel,
  resolveModelRef,
  type ResolvedModel,
} from "@/lib/inference"
import {
  appendEvent,
  appendMessage,
  ensureConversation,
  finishRun,
  startRun,
  type ConversationEvent,
  type ConversationRun,
} from "@/lib/conversations"
import {
  appendAssistantMessage,
  assistantContext,
  getAssistantConversation,
  listAssistantMessages,
  type AssistantContext,
} from "@/lib/assistant-store"
import { createCapturingFetch, createShipyardCapture } from "@/lib/inference/shipyard-capture"
import { inferenceOrigin, resolveRuntimeShipyardKey } from "@/lib/shipyard-connect-server"
import { delivery, fence } from "@/lib/artifact-thread"
import { SHIPYARD_AUTO_MODEL } from "@/lib/route-preview"
import { adminClient, CHIEF_RUNTIME_AGENT } from "@/lib/tenancy"
import { chiefSystemPrompt } from "@/lib/onboarding-server"
import { recordTurn } from "@/lib/memory"
import { buildProtocolPrompt, MAKE_TASK_INSTRUCTION, parseBriefBlocks, parseMention, pickChief } from "@/lib/briefs"
import { createBriefs, loadRoster, maxBriefBudgetCents } from "@/lib/briefs-store"
import { buildChiefExecutiveTools } from "@/lib/chief-chat-tools"
import { CHIEF_EXECUTIVE_TOOLS_PROMPT, parseChiefBriefs } from "@/lib/chief-chat-tools-pure"

const HISTORY_TURNS = 20
const HISTORY_CHARS = 12000
const TASK_HISTORY_TURNS = 400
const TASK_HISTORY_CHARS = 150000

async function priorTurns(
  ctx: AssistantContext,
  conversationId: string,
  limits: { turns: number; chars: number } = { turns: HISTORY_TURNS, chars: HISTORY_CHARS },
): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const messages = await listAssistantMessages(ctx, conversationId, 1000).catch(() => [])
  const turns = messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
    .slice(-limits.turns)
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }))
  const kept: typeof turns = []
  let total = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    total += turns[i].content.length
    if (total > limits.chars) break
    kept.unshift(turns[i])
  }
  return kept
}

interface IncomingMessage {
  id?: string
  role?: string
  content?: string
  parts?: Array<{ type?: string; text?: string }>
}

function extractText(message: IncomingMessage | undefined): string {
  if (!message) return ""
  if (typeof message.content === "string") return message.content
  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
  }
  return ""
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    messages?: IncomingMessage[]
    conversationId?: string
    agent?: string
    sessionId?: string
    taskId?: string
    model?: unknown
    makeTask?: boolean
  }

  const conversationId = body.conversationId ?? "main-chat"
  let agent = body.agent ?? ""
  const sessionId = body.sessionId
  const taskId = body.taskId
  const messages = Array.isArray(body.messages) ? body.messages : []
  const latestUserMessage = [...messages].reverse().find((message) => message.role === "user")
  const prompt = extractText(latestUserMessage)

  if (!prompt.trim()) {
    return new Response("Message is required", { status: 400 })
  }

  const capture = createShipyardCapture()

  let override: ResolvedModel | null = null
  if (body.model !== undefined && body.model !== null) {
    const ref = typeof body.model === "string" ? body.model.trim() : ""
    const parsed = ref ? parseModelRef(ref) : null
    const providerOk =
      parsed !== null &&
      listConfiguredProviders().some((p) => p.provider === parsed.provider && p.configured)
    if (!providerOk) {
      return Response.json({ error: "Model provider is not configured on this server" }, { status: 400 })
    }
    override = buildModel(ref, capture)
    if (!override) {
      return Response.json({ error: "Model could not be built" }, { status: 400 })
    }
  }

  const ctx = await assistantContext()
  const roster = ctx ? await loadRoster(ctx.supabase, ctx.workspaceId).catch(() => []) : []
  const chiefAgent = pickChief(roster)?.key ?? CHIEF_RUNTIME_AGENT
  if (!agent) agent = chiefAgent

  // Never write single-owner file shadows on Vercel or for non-owner beta workspaces.
  const allowFileShadow = (!ctx || ctx.isOwner) && !process.env.VERCEL && !process.env.VERCEL_ENV
  if (allowFileShadow) {
    await ensureConversation(conversationId, {
      title: conversationId === "main-chat" ? "Main chat" : "Untitled conversation",
      agent,
      taskId,
    }).catch(() => null)
  }

  const assistantChat = ctx ? await getAssistantConversation(ctx, conversationId) : null
  if (ctx && !ctx.isOwner && !assistantChat) {
    return Response.json({ error: "Conversation not found" }, { status: 404 })
  }

  const projectId = assistantChat?.projectId ?? null
  const makeTask = body.makeTask === true
  const history =
    assistantChat && ctx
      ? await priorTurns(
          ctx,
          conversationId,
          makeTask ? { turns: TASK_HISTORY_TURNS, chars: TASK_HISTORY_CHARS } : undefined,
        )
      : []

  let modelPrompt = prompt
  if (assistantChat && ctx && projectId) {
    const mention = parseMention(prompt, roster)
    if (mention.agentKey) {
      agent = mention.agentKey
      modelPrompt = mention.text || prompt
    }
  }

  const isChiefWithWorkspace = Boolean(assistantChat && ctx && agent === chiefAgent)

  // Resolve model: prefer explicit composer override, then Shipyard auto (`x-dock-run: worker` when Chief tools
  // are attached so tiny 3B local dev models do not stall tool calls), then per-agent env model.
  let resolvedModel = override
  if (!resolvedModel || resolvedModel.provider === "shipyard") {
    const configuredRef = resolveModelRef(agent)
    const isTinyLocalDev = Boolean(configuredRef && /^ollama\/.*:3b/i.test(configuredRef))
    let shipyardKey: string | null = null
    if (ctx) {
      const rk = await resolveRuntimeShipyardKey(adminClient(), {
        workspaceId: ctx.workspaceId,
        ownerId: ctx.userId,
        isOwnerHint: Boolean(ctx.isOwner),
      }).catch(() => null)
      if (rk && "key" in rk && typeof rk.key === "string" && rk.key.trim()) {
        shipyardKey = rk.key.trim()
      }
    } else {
      shipyardKey = process.env.SHIPYARD_INFERENCE_API_KEY?.trim() || null
    }
    const shipyardAvailable = Boolean(process.env.SHIPYARD_INFERENCE_URL || shipyardKey)

    if (resolvedModel?.provider === "shipyard" && shipyardAvailable) {
      const origin = inferenceOrigin()
      const baseURL = `${origin}/v1`
      const normalizedModelId =
        resolvedModel.modelId === "claude-sonnet-4-5" ? "auto" : resolvedModel.modelId
      const shipyard = createOpenAI({
        apiKey: shipyardKey ?? "dev-key",
        baseURL,
        ...(isChiefWithWorkspace ? { headers: { "x-dock-run": "worker" } } : {}),
        fetch: createCapturingFetch(baseURL, capture),
      })
      resolvedModel = {
        model: shipyard.chat(normalizedModelId),
        label: `shipyard/${normalizedModelId}`,
        provider: "shipyard",
        modelId: normalizedModelId,
      }
    } else if (!resolvedModel && shipyardAvailable && (!configuredRef || (isChiefWithWorkspace && isTinyLocalDev))) {
      const origin = inferenceOrigin()
      const baseURL = `${origin}/v1`
      const shipyard = createOpenAI({
        apiKey: shipyardKey ?? "dev-key",
        baseURL,
        ...(isChiefWithWorkspace ? { headers: { "x-dock-run": "worker" } } : {}),
        fetch: createCapturingFetch(baseURL, capture),
      })
      resolvedModel = {
        model: shipyard.chat("auto"),
        label: SHIPYARD_AUTO_MODEL,
        provider: "shipyard",
        modelId: "auto",
      }
    } else if (!resolvedModel) {
      resolvedModel = resolveModel(agent, capture)
    }
  }

  const runId = allowFileShadow
    ? (
        await startRun(conversationId, {
          agent,
          runtime: resolvedModel ? `inference:${resolvedModel.label}` : runtime.name,
          taskId,
        })
      ).id
    : randomUUID()

  if (allowFileShadow) {
    await appendEvent(conversationId, {
      type: "run.started",
      runId,
      agent,
      summary: `${agent} started a streamed run via ${resolvedModel ? resolvedModel.label : runtime.name}`,
      data: { runtime: resolvedModel ? `inference:${resolvedModel.label}` : runtime.name, taskId, projectId },
    }).catch(() => null)
  }

  if (assistantChat && ctx) {
    await appendAssistantMessage(ctx, conversationId, {
      role: "user",
      content: prompt,
      agent,
      meta: { runId, projectId },
    })
  } else if (allowFileShadow) {
    await appendMessage(conversationId, {
      role: "user",
      text: prompt,
      agent,
      timestamp: Date.now(),
      runId,
    })
  }

  if (allowFileShadow) {
    await appendEvent(conversationId, {
      type: "message.user",
      runId,
      agent,
      summary: `User sent a streamed message to ${agent}`,
    }).catch(() => null)
  }

  const runStartedAt = new Date().toISOString()

  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      const textId = randomUUID()
      writer.write({ type: "start-step" })
      writer.write({ type: "text-start", id: textId })

      try {
        let reply = ""
        let upstreamStreamError: unknown = null

        const beacon = assistantChat && ctx && ctx.role === "owner"
          ? await prepareBeacon(adminClient(), ctx.workspaceId, ctx.userId, agent, modelPrompt)
          : undefined
        let toolError = false
        let evidenceForCheck: {toolName:string;output:unknown}[]=[]
        let truncated=false
        const chiefToolBundle =
          isChiefWithWorkspace && ctx
            ? buildChiefExecutiveTools({
                ctx: { ...ctx, beacon },
                projectId,
                conversationId,
                chiefKey: chiefAgent,
                roster,
              })
            : null

        const base = agent === chiefAgent ? await chiefSystemPrompt(projectId, prompt) : null
        const systemParts = [
          base,
          beacon?.skillBlock,
          beacon?.correction(),
          chiefToolBundle && beacon?.tools(chiefToolBundle.tools),
          chiefToolBundle ? CHIEF_EXECUTIVE_TOOLS_PROMPT : null,
          projectId ? buildProtocolPrompt(roster) : null,
          projectId && makeTask ? MAKE_TASK_INSTRUCTION : null,
          projectId && chiefToolBundle
            ? makeTask
              ? "For this task use only one brief block, not the staging tool. Choose the smallest suitable non-Chief team."
              : "For explicit delegation use stage_swarm_brief instead of a brief block. Never use both."
            : null,
        ].filter(Boolean)
        const system = systemParts.length > 0 ? systemParts.join("\n\n") : null

        const result = await inferenceStream({
          message: modelPrompt,
          agent,
          override: resolvedModel,
          system: system ?? undefined,
          history: history.length > 0 ? history : undefined,
          tools: chiefToolBundle?.tools,
          maxSteps: 4,
          maxOutputTokens: chiefToolBundle ? 1500 : undefined,
          onError: ({ error }) => {
            upstreamStreamError = error
          },
        })

        let telemetry: ReturnType<typeof collectRunTelemetry> = null
        if (result) {
          for await (const delta of result.textStream) {
            reply += delta
            writer.write({ type: "text-delta", id: textId, delta })
          }

          let steps: Awaited<typeof result.steps> = []
          try {
            steps = await result.steps
            evidenceForCheck=steps.flatMap(s=>s.toolResults.map(tr=>({toolName:tr.toolName,output:tr.output})))
            truncated=["length","error","content-filter"].includes(steps.at(-1)?.finishReason??"")
            toolError = steps.some(step => step.content.some(c => c.type === "tool-error") ||
              step.toolResults.some(tr => {
                const out = tr.output as {ok?:boolean; staged?:boolean; error?:unknown} | null
                return out?.ok === false || out?.staged === false || !!out?.error
              }))
            telemetry = collectRunTelemetry(steps, capture)
          } catch {
            telemetry = null
          }

          if (!reply.trim() && chiefToolBundle?.usedTools.includes("stage_swarm_brief")) {
            reply = chiefToolBundle.stagedBriefIds.length > 0
              ? "Proposed brief staged for review. No work starts or money is spent until you approve."
              : "I couldn't confirm a proposed brief. Check Work before trying again."
            writer.write({ type: "text-delta", id: textId, delta: reply })
          }

          // AI SDK v6 safeguard: if Chief spent its steps executing tools without a final prose step,
          // or if an upstream stream attempt closed empty, synthesize/recover via a plain generateText turn.
          if (!reply.trim() && resolvedModel) {
            const evidence = steps
              .flatMap((s) => s.toolResults ?? [])
              .map((tr) => `[${tr.toolName}] ${JSON.stringify("output" in tr ? tr.output : tr)}`)
              .join("\n\n")
              .slice(0, 8000)
            try {
              const synth = await generateText({
                model: resolvedModel.model,
                system: system ?? undefined,
                prompt: evidence
                  ? `${modelPrompt}\n\n---\nTOOL RESULTS:\n${evidence}\n\n---\nAnswer the user's question directly and concisely using these findings.`
                  : modelPrompt,
                maxOutputTokens: 900,
              })
              if (synth.text.trim()) {
                reply = synth.text.trim()
                writer.write({ type: "text-delta", id: textId, delta: reply })
              }
            } catch (fallbackErr) {
              upstreamStreamError = upstreamStreamError ?? fallbackErr
            }
          }

          if (!reply.trim()) {
            const errMsg =
              upstreamStreamError instanceof Error
                ? upstreamStreamError.message
                : "Chief could not complete that response right now. Please hit Regenerate."
            throw new Error(errMsg)
          }
        } else {
          reply = await runtime.chat({ message: prompt, sessionId })
          const chunks = reply.match(/.{1,24}(\s|$)/g) ?? [reply]
          for (const chunk of chunks) {
            writer.write({ type: "text-delta", id: textId, delta: chunk })
          }
        }

        writer.write({ type: "text-end", id: textId })
        writer.write({ type: "finish-step" })

        if (assistantChat && ctx) {
          let storedText = reply
          let fencedBriefIds: string[] = []
          if (projectId) {
            const parsed = chiefToolBundle
              ? parseChiefBriefs(reply, roster, chiefAgent, maxBriefBudgetCents(), chiefToolBundle.usedTools)
              : parseBriefBlocks(reply, maxBriefBudgetCents())
            storedText = parsed.text
            if (parsed.proposals.length > 0) {
              const known = new Set(roster.map((a) => a.key))
              const chief = pickChief(roster)?.key ?? agent
              const resolve = (key: string | null) => (key && known.has(key) ? key : chief)
              const proposals = chiefToolBundle ? parsed.proposals : parsed.proposals.map((p) => ({
                ...p,
                agentKey: resolve(p.agentKey),
                assignments: p.assignments.map((a) => ({ ...a, agentKey: resolve(a.agentKey) })),
              }))
              const briefs = await createBriefs(
                ctx.supabase,
                { workspaceId: ctx.workspaceId, ownerId: ctx.userId },
                { projectId, conversationId, proposals, defaultAgentKey: chief },
              ).catch((error) => {
                if (chiefToolBundle) storedText = "I couldn't confirm the proposal. Check Work before trying again."
                console.error("[briefs] could not store proposals", error)
                return []
              })
              fencedBriefIds = briefs.map((b) => b.id)
            }
          }

          const allBriefIds = Array.from(
            new Set([...(chiefToolBundle?.stagedBriefIds ?? []), ...fencedBriefIds]),
          )
          const toolsUsed = chiefToolBundle?.usedTools ?? []
          const toolSpans = chiefToolBundle?.toolSpans ?? []
          const runCompletedAt = new Date().toISOString()

          // Fallback telemetry from captured Shipyard HTTP headers/frames when SDK steps were empty
          const effectiveTelemetry =
            telemetry ??
            (capture.calls.length > 0
              ? {
                  calls: capture.calls.map((c, idx) => ({
                    index: idx,
                    model: c.model,
                    provider: c.provider,
                    startedAt: c.startedAt,
                    endedAt: c.endedAt ?? runCompletedAt,
                    inputTokens: c.inputTokens,
                    outputTokens: c.outputTokens,
                    cachedInputTokens: c.cachedInputTokens,
                    routingTier: c.routingTier,
                    routingTokens: c.routingTokens,
                    failover: c.failover,
                    costUsd: c.costUsd,
                  })),
                  inputTokens: capture.calls.every((c) => c.inputTokens !== null)
                    ? capture.calls.reduce((s, c) => s + (c.inputTokens ?? 0), 0)
                    : null,
                  outputTokens: capture.calls.every((c) => c.outputTokens !== null)
                    ? capture.calls.reduce((s, c) => s + (c.outputTokens ?? 0), 0)
                    : null,
                  costUsd: capture.calls.every((c) => c.costUsd !== null)
                    ? capture.calls.reduce((s, c) => s + (c.costUsd ?? 0), 0)
                    : null,
                }
              : undefined)

          const traceRun: ConversationRun = {
            id: runId,
            conversationId,
            agent,
            runtime: resolvedModel ? `inference:${resolvedModel.label}` : runtime.name,
            status: "completed",
            startedAt: runStartedAt,
            completedAt: runCompletedAt,
            ...(taskId ? { taskId } : {}),
            ...(effectiveTelemetry ? { telemetry: effectiveTelemetry } : {}),
          }

          const traceEvents: ConversationEvent[] = [
            {
              id: `${runId}-u`,
              conversationId,
              type: "message.user",
              timestamp: runStartedAt,
              agent,
              runId,
              summary: `User sent message to ${agent}`,
            },
            ...toolSpans.flatMap((sp, idx): ConversationEvent[] => [
              {
                id: `${runId}-ts-${idx}`,
                conversationId,
                type: "activity.started",
                timestamp: sp.startedAt,
                agent,
                runId,
                summary: `Tool · ${sp.toolName}`,
                data: { activityId: `tool_${idx}` },
              },
              {
                id: `${runId}-tc-${idx}`,
                conversationId,
                type: "activity.completed",
                timestamp: sp.completedAt,
                agent,
                runId,
                summary: `Completed ${sp.toolName}`,
                data: { activityId: `tool_${idx}` },
              },
            ]),
            {
              id: `${runId}-a`,
              conversationId,
              type: "message.assistant",
              timestamp: runCompletedAt,
              agent,
              runId,
              summary: `${agent} replied`,
            },
          ]

          const artifact = isChiefWithWorkspace ? delivery(storedText, chiefToolBundle?.htmlPreviews ?? []) : null
          if (artifact?.fromTool) storedText = `${storedText.slice(0, 95000)}\n\n${fence(artifact)}`
          await appendAssistantMessage(ctx, conversationId, {
            role: "assistant",
            content: storedText,
            agent,
            meta: {
              runId,
              projectId,
              ...(artifact && { artifactId: artifact.id, artifactTitle: artifact.title, artifactVersion: 1 }),
              ...(allBriefIds.length > 0 ? { briefIds: allBriefIds } : {}),
              ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
              ...(beacon && { beacon: {...beacon.snapshot(toolError),
                digest:createHash("sha256").update(storedText).digest("hex"),
                assessment:checkReply(modelPrompt,storedText,evidenceForCheck,truncated||!!upstreamStreamError),
              } }),
              trace: { run: traceRun, events: traceEvents },
            },
          })

          const turnOwner = { userId: ctx.userId, workspaceId: ctx.workspaceId }
          const turn = { userText: prompt, assistantText: storedText }
          try {
            after(() => recordTurn(turnOwner, conversationId, projectId, turn))
          } catch {
            void recordTurn(turnOwner, conversationId, projectId, turn)
          }
        } else if (allowFileShadow) {
          await appendMessage(conversationId, {
            role: "assistant",
            text: reply,
            agent,
            timestamp: Date.now(),
            runId,
          })
        }

        if (allowFileShadow) {
          await appendEvent(conversationId, {
            type: "message.assistant",
            runId,
            agent,
            summary: `${agent} replied in streamed chat`,
          }).catch(() => null)
          await finishRun(conversationId, runId, {
            status: "completed",
            telemetry: telemetry ?? undefined,
          }).catch(() => null)
          await appendEvent(conversationId, {
            type: "run.completed",
            runId,
            agent,
            summary: `${agent} completed the streamed run`,
          }).catch(() => null)
        }
      } catch (error) {
        if(assistantChat && ctx?.role==="owner"){
          try{
            await ctx.supabase.rpc("beacon_chat_failure",{p_workspace:ctx.workspaceId,p_conversation:conversationId,p_run:runId})
              .abortSignal(AbortSignal.timeout(1500))
          }catch{ /* Preserve the original stream error. */ }
        }
        const message = error instanceof Error ? error.message : "Failed to process message"
        if (allowFileShadow) {
          await finishRun(conversationId, runId, { status: "failed", error: message }).catch(() => null)
          await appendEvent(conversationId, {
            type: "run.failed",
            runId,
            agent,
            summary: `${agent} failed the streamed run`,
            data: { error: message },
          }).catch(() => null)
        }
        throw error
      }
    },
    onError: (error) => (error instanceof Error ? error.message : "Something went wrong"),
  })

  return createUIMessageStreamResponse({ stream })
}
