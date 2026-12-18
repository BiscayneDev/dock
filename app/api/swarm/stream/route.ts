import { NextResponse } from "next/server"
import { adminClient, loadWorkspaceState } from "@/lib/tenancy"
import { assistantContext, isUuid } from "@/lib/assistant-store"
import { SPECIALIST_LABELS } from "@/lib/briefs"
import { getBrief, recordRunOutcome } from "@/lib/briefs-store"
import {
  addEvent,
  complete,
  DEFAULT_LEASE_SECONDS,
  listEventsForRuns,
  normalizeActorKind,
  normalizeActorRef,
  type RunEvent,
  type TaskRun,
} from "@/lib/queue"
import type { RunStatus, RunTarget } from "@/lib/task-runs"
import {
  formatSwarmSse,
  type SwarmRunStatus,
  type SwarmStreamEvent,
} from "@/lib/swarm-types"
import {
  loadBriefSyntheses,
  runAndPersistChiefSynthesis,
  type FallbackSynthesisInput,
} from "@/lib/swarm-synthesis-server"
import { processRun, type WorkerStreamEvent } from "@/lib/worker"
import { nextStreamWaveAction } from "@/lib/worker-upstream-pure"

export const dynamic = "force-dynamic"
export const maxDuration = 300

const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
}

const KEEPALIVE_INTERVAL_MS = 12_000
const TAIL_POLL_MS = 800
const MAX_STREAM_MS = 240_000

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

function eventDetail(ev: RunEvent): Record<string, unknown> {
  const raw = ev.data ?? {}
  if (raw.detail && typeof raw.detail === "object" && !Array.isArray(raw.detail)) {
    return raw.detail as Record<string, unknown>
  }
  return raw
}

function servedModelFromEvents(events: RunEvent[]): string | null {
  let servedModel: string | null = null
  for (const ev of events) {
    if (ev.kind !== "model_call") continue
    const detail = eventDetail(ev)
    const served =
      typeof detail.servedModel === "string" && detail.servedModel.trim()
        ? detail.servedModel.trim()
        : null
    const requested =
      typeof detail.model === "string" && detail.model.trim() ? detail.model.trim() : null
    if (served || requested) {
      servedModel = served ?? requested
    }
  }
  return servedModel
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export async function POST(request: Request) {
  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 })
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const briefId = typeof body?.briefId === "string" ? body.briefId.trim() : ""
  if (!briefId || !isUuid(briefId)) {
    return NextResponse.json({ error: "Valid briefId is required" }, { status: 400 })
  }

  let state
  let brief
  try {
    ;[state, brief] = await Promise.all([
      loadWorkspaceState(ctx.supabase, ctx.workspaceId),
      getBrief(ctx.supabase, briefId),
    ])
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load brief"
    return NextResponse.json({ error: message }, { status: 500 })
  }

  if (!brief || brief.workspaceId !== state.workspaceId) {
    return NextResponse.json({ error: "Brief not found" }, { status: 404 })
  }
  if (brief.state === "proposed" || brief.state === "cancelled") {
    return NextResponse.json({ error: `Brief is ${brief.state}` }, { status: 409 })
  }

  const workspaceId = state.workspaceId
  const userId = ctx.userId
  const agentNameByKey = new Map(state.agents.map((a) => [a.runtimeAgent, a.displayName]))
  const resolveAgentName = (agentKey: string) =>
    agentNameByKey.get(agentKey) ?? SPECIALIST_LABELS[agentKey] ?? agentKey

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const sendRaw = (chunk: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          closed = true
        }
      }
      const send = (event: SwarmStreamEvent) => {
        sendRaw(formatSwarmSse(event))
      }

      sendRaw(": connected\n\n")
      const pingInterval = setInterval(() => {
        sendRaw(": ping\n\n")
      }, KEEPALIVE_INTERVAL_MS)

      try {
        const admin = adminClient()
        const deadlineMs = Date.now() + MAX_STREAM_MS
        const workerId = `swarm-sse-${process.env.VERCEL_DEPLOYMENT_ID ?? "local"}-${process.pid}-${Date.now()}`.slice(
          0,
          200,
        )

        const { data: initialRows, error: initialErr } = await admin
          .from("task_runs")
          .select("*")
          .eq("workspace_id", workspaceId)
          .contains("payload", { briefId })
          .order("created_at", { ascending: true })
          .limit(12)
        if (initialErr) throw new Error(`task_runs: ${initialErr.message}`)

        const totalRunCount = (initialRows ?? []).length || brief.assignments.length

        send({
          type: "swarm_started",
          briefId,
          runCount: totalRunCount,
          budgetCents: brief.budgetCents,
        })

        const claimAndStreamOne = async (candidate: RawRow): Promise<void> => {
          const candidateId = candidate.id as string
          const prevAttempts = typeof candidate.attempts === "number" ? candidate.attempts : 0
          const prevStartedAt = (candidate.started_at as string | null) ?? null
          const claimNowIso = new Date().toISOString()
          const leaseUntilIso = new Date(Date.now() + DEFAULT_LEASE_SECONDS * 1000).toISOString()

          const { data: leased, error: leaseErr } = await admin
            .from("task_runs")
            .update({
              status: "leased",
              lease_owner: workerId,
              lease_until: leaseUntilIso,
              attempts: prevAttempts + 1,
              started_at: prevStartedAt ?? claimNowIso,
              updated_at: claimNowIso,
            })
            .eq("id", candidateId)
            .eq("workspace_id", workspaceId)
            .eq("status", "queued")
            .select("*")
            .maybeSingle()

          if (leaseErr || !leased) return
          const run = toTaskRun(leased as unknown as RawRow)
          const agentName = resolveAgentName(run.agentKey)

          send({
            type: "run_status",
            briefId,
            runId: run.id,
            agentKey: run.agentKey,
            agentName,
            status: "leased",
            servedModel: null,
            spentCents: run.spentCents,
            error: null,
          })

          await addEvent(admin, run.id, "leased", {
            worker: workerId,
            attempt: run.attempts,
          }).catch(() => null)

          const onStreamEvent = (ev: WorkerStreamEvent) => {
            if (ev.kind === "running") {
              send({
                type: "run_status",
                briefId,
                runId: ev.runId,
                agentKey: ev.agentKey,
                agentName,
                status: "running",
                servedModel: null,
                spentCents: run.spentCents,
                error: null,
              })
            } else if (ev.kind === "tool_step") {
              send({
                type: "tool_step",
                briefId,
                runId: ev.runId,
                agentKey: ev.agentKey,
                tool: ev.tool,
                label: ev.label,
                step: ev.step,
                createdAt: ev.createdAt,
              })
            } else if (ev.kind === "text_delta") {
              send({
                type: "text_delta",
                briefId,
                runId: ev.runId,
                agentKey: ev.agentKey,
                preview: ev.preview,
              })
            } else if (ev.kind === "finished") {
              send({
                type: "run_status",
                briefId,
                runId: ev.runId,
                agentKey: ev.agentKey,
                agentName,
                status: ev.status,
                servedModel: ev.servedModel,
                spentCents: ev.spentCents,
                error: ev.error,
              })
            }
          }

          try {
            await processRun(admin, run, {
              workerId,
              maxRuns: 1,
              deadlineMs,
              onStreamEvent,
            })
          } catch (err) {
            const message = (err instanceof Error ? err.message : "worker error").slice(0, 1000)
            await complete(admin, run.id, workerId, {
              status: "failed",
              error: message,
            }).catch(() => null)
            await recordRunOutcome(admin, run, briefId, "failed", {
              error: message,
            }).catch(() => null)
            send({
              type: "run_status",
              briefId,
              runId: run.id,
              agentKey: run.agentKey,
              agentName,
              status: "failed",
              servedModel: null,
              spentCents: run.spentCents,
              error: message,
            })
          }
        }

        while (!request.signal.aborted && !closed && Date.now() < deadlineMs - 5_000) {
          const { data: waveRows, error: waveErr } = await admin
            .from("task_runs")
            .select("*")
            .eq("workspace_id", workspaceId)
            .contains("payload", { briefId })
            .order("created_at", { ascending: true })
            .limit(12)
          if (waveErr) throw new Error(`task_runs: ${waveErr.message}`)

          const rawRows = (waveRows ?? []) as unknown as RawRow[]
          const rows = rawRows.map((r) => ({
            id: String(r.id ?? ""),
            status: String(r.status ?? ""),
            payload: r.payload,
          }))
          const action = nextStreamWaveAction(rows)
          if (action.kind === "done") {
            break
          }
          if (action.kind === "claim") {
            const rawById = new Map(rawRows.map((r) => [String(r.id ?? ""), r]))
            const waveCandidates = action.runIds
              .map((id) => rawById.get(id))
              .filter((r): r is RawRow => Boolean(r))
            if (waveCandidates.length > 0) {
              await Promise.all(waveCandidates.map((c) => claimAndStreamOne(c)))
            }
            continue
          }
          await sleepWithAbort(TAIL_POLL_MS, request.signal)
        }

        send({ type: "chief_synthesizing", briefId })

        const synthesis = await runAndPersistChiefSynthesis({
          admin,
          briefId,
          workspaceId,
          ownerId: userId,
          onDelta: (preview) => send({ type: "synthesis_delta", briefId, preview }),
        }).catch(() => null)

        const [finalBrief, finalRunsRes] = await Promise.all([
          getBrief(admin, briefId).catch(() => null),
          admin
            .from("task_runs")
            .select("status, spent_cents")
            .eq("workspace_id", workspaceId)
            .contains("payload", { briefId }),
        ])

        const finalRunRows = (finalRunsRes.data ?? []) as Array<{
          status: string
          spent_cents: number | null
        }>
        const spentCents = finalRunRows.reduce((sum, r) => sum + (r.spent_cents ?? 0), 0)
        const finalState: "succeeded" | "failed" =
          finalBrief?.state === "succeeded"
            ? "succeeded"
            : finalBrief?.state === "failed" || finalBrief?.state === "cancelled"
              ? "failed"
              : finalRunRows.length > 0 && finalRunRows.every((r) => r.status === "succeeded")
                ? "succeeded"
                : "failed"

        send({
          type: "swarm_complete",
          briefId,
          state: finalState,
          spentCents,
          synthesis,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : "Swarm stream failed"
        send({ type: "swarm_error", briefId, error: message })
      } finally {
        clearInterval(pingInterval)
        if (!closed) {
          closed = true
          try {
            controller.close()
          } catch {
            // Stream already closed by reader
          }
        }
      }
    },
  })

  return new Response(stream, { headers: SSE_HEADERS })
}

export async function GET(request: Request) {
  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 })
  }

  const rawBriefId = new URL(request.url).searchParams.get("briefId") ?? ""
  const briefId = rawBriefId.trim()
  if (!briefId || !isUuid(briefId)) {
    return NextResponse.json({ error: "Valid briefId is required" }, { status: 400 })
  }

  let state
  let initialBrief
  try {
    ;[state, initialBrief] = await Promise.all([
      loadWorkspaceState(ctx.supabase, ctx.workspaceId),
      getBrief(ctx.supabase, briefId),
    ])
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load brief"
    return NextResponse.json({ error: message }, { status: 500 })
  }

  if (!initialBrief || initialBrief.workspaceId !== state.workspaceId) {
    return NextResponse.json({ error: "Brief not found" }, { status: 404 })
  }

  const workspaceId = state.workspaceId
  const agentNameByKey = new Map(state.agents.map((a) => [a.runtimeAgent, a.displayName]))
  const resolveAgentName = (agentKey: string) =>
    agentNameByKey.get(agentKey) ?? SPECIALIST_LABELS[agentKey] ?? agentKey

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const sendRaw = (chunk: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          closed = true
        }
      }
      const send = (event: SwarmStreamEvent) => {
        sendRaw(formatSwarmSse(event))
      }

      sendRaw(": connected\n\n")
      const pingInterval = setInterval(() => {
        sendRaw(": ping\n\n")
      }, KEEPALIVE_INTERVAL_MS)

      const onAbort = () => {
        closed = true
      }
      request.signal.addEventListener("abort", onAbort, { once: true })

      try {
        const readClient =
          process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
            ? adminClient()
            : ctx.supabase

        const deadlineMs = Date.now() + MAX_STREAM_MS
        const seenRunSnapshot = new Map<string, string>()
        const seenEventIds = new Set<string>()
        const stepCountByRun = new Map<string, number>()

        while (!request.signal.aborted && !closed && Date.now() < deadlineMs) {
          const [currentBrief, runsRes] = await Promise.all([
            getBrief(readClient, briefId),
            readClient
              .from("task_runs")
              .select("*")
              .eq("workspace_id", workspaceId)
              .contains("payload", { briefId })
              .order("created_at", { ascending: true })
              .limit(12),
          ])

          if (runsRes.error) throw new Error(`task_runs: ${runsRes.error.message}`)
          if (!currentBrief || currentBrief.workspaceId !== workspaceId) {
            send({ type: "swarm_error", briefId, error: "Brief not found" })
            break
          }

          const runs = ((runsRes.data ?? []) as unknown as RawRow[])
            .map(toTaskRun)
            .filter((r) => r.workspaceId === workspaceId && r.payload.briefId === briefId)

          const runIds = runs.map((r) => r.id)
          const events = runIds.length > 0 ? await listEventsForRuns(readClient, runIds) : []
          const eventsByRun = new Map<string, RunEvent[]>()
          for (const ev of events) {
            const bucket = eventsByRun.get(ev.runId)
            if (bucket) bucket.push(ev)
            else eventsByRun.set(ev.runId, [ev])
          }

          for (const run of runs) {
            const runEvents = eventsByRun.get(run.id) ?? []
            const servedModel = servedModelFromEvents(runEvents)
            const snapshot = `${run.status}|${servedModel ?? ""}|${run.spentCents}|${run.error ?? ""}`

            if (seenRunSnapshot.get(run.id) !== snapshot) {
              seenRunSnapshot.set(run.id, snapshot)
              send({
                type: "run_status",
                briefId,
                runId: run.id,
                agentKey: run.agentKey,
                agentName: resolveAgentName(run.agentKey),
                status: run.status as SwarmRunStatus,
                servedModel,
                spentCents: run.spentCents,
                error: run.error,
              })
            }

            for (const ev of runEvents) {
              if (seenEventIds.has(ev.id)) continue
              seenEventIds.add(ev.id)
              if (ev.kind !== "tool_call") continue
              const detail = eventDetail(ev)
              const tool = typeof detail.tool === "string" ? detail.tool.trim() : ""
              const label =
                typeof detail.label === "string" && detail.label.trim()
                  ? detail.label.trim()
                  : tool
              if (!tool && !label) continue
              const prevSteps = stepCountByRun.get(run.id) ?? 0
              const step =
                typeof detail.step === "number" && Number.isFinite(detail.step)
                  ? detail.step
                  : prevSteps + 1
              stepCountByRun.set(run.id, Math.max(prevSteps, step))
              send({
                type: "tool_step",
                briefId,
                runId: run.id,
                agentKey: run.agentKey,
                tool: tool || "tool",
                label: label || tool || "tool",
                step,
                createdAt: ev.createdAt,
              })
            }
          }

          if (
            currentBrief.state === "succeeded" ||
            currentBrief.state === "failed" ||
            currentBrief.state === "cancelled"
          ) {
            const runIdsByBrief = new Map<string, string[]>([[briefId, runIds]])
            const fallbackByBrief = new Map<string, FallbackSynthesisInput>([
              [
                briefId,
                {
                  briefId,
                  goal: currentBrief.goal,
                  context: currentBrief.context || undefined,
                  runs: runs.map((r) => ({
                    agentKey: r.agentKey,
                    agentName: resolveAgentName(r.agentKey),
                    status: r.status,
                    output: r.output,
                    error: r.error,
                  })),
                },
              ],
            ])
            const synthesisMap = await loadBriefSyntheses(
              readClient,
              runIdsByBrief,
              fallbackByBrief,
            ).catch(() => new Map())
            const synthesis = synthesisMap.get(briefId) ?? null
            const spentCents = runs.reduce((sum, r) => sum + r.spentCents, 0)
            const finalState: "succeeded" | "failed" =
              currentBrief.state === "succeeded" ? "succeeded" : "failed"

            send({
              type: "swarm_complete",
              briefId,
              state: finalState,
              spentCents,
              synthesis,
            })
            break
          }

          await sleepWithAbort(TAIL_POLL_MS, request.signal)
        }
      } catch (error) {
        if (!request.signal.aborted) {
          const message = error instanceof Error ? error.message : "Swarm tailer failed"
          send({ type: "swarm_error", briefId, error: message })
        }
      } finally {
        request.signal.removeEventListener("abort", onAbort)
        clearInterval(pingInterval)
        if (!closed) {
          closed = true
          try {
            controller.close()
          } catch {
            // Stream already closed
          }
        }
      }
    },
  })

  return new Response(stream, { headers: SSE_HEADERS })
}
