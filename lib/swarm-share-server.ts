import type { SupabaseClient } from "@supabase/supabase-js"
import { SPECIALIST_LABELS } from "@/lib/briefs"
import { getBrief } from "@/lib/briefs-store"
import { addEvent, listEventsForRuns, type RunEvent } from "@/lib/queue"
import {
  loadBriefSyntheses,
  type FallbackSynthesisInput,
} from "@/lib/swarm-synthesis-server"
import type { ChiefSynthesisEnvelope } from "@/lib/swarm-types"
import type { RunStatus } from "@/lib/task-runs"
import {
  rollupRunEventsEconomics,
  type EventEconomicsRollup,
} from "@/lib/run-economics"
import {
  decodeShareToken,
  encodeShareToken,
  mintShareNonceHex,
  resolveActiveShareNonce,
  verifyShareNonce,
} from "@/lib/swarm-share"

export interface PublicReceiptToolStep {
  tool: string
  label: string
  createdAt: string
}

export interface PublicReceiptSpecialist {
  agentKey: string
  agentName: string
  status: RunStatus
  servedModel: string | null
  spentCents: number
  budgetCents: number
  output: string | null
  toolSteps: PublicReceiptToolStep[]
}

export interface PublicSwarmReceipt {
  goal: string
  state: "succeeded" | "failed"
  budgetCents: number
  spentCents: number
  createdAt: string
  finishedAt: string | null
  synthesis: ChiefSynthesisEnvelope | null
  outputSummary: string | null
  specialists: PublicReceiptSpecialist[]
  economics: EventEconomicsRollup
}

type RawRunRow = Record<string, unknown>

function unwrapEventDetail(ev: RunEvent): Record<string, unknown> {
  const raw = ev.data ?? {}
  if (raw.detail && typeof raw.detail === "object" && !Array.isArray(raw.detail)) {
    return raw.detail as Record<string, unknown>
  }
  return raw
}

export function extractSharePathFromEvents(
  events: RunEvent[],
  briefId: string,
): string | null {
  const nonce = resolveActiveShareNonce(events, briefId)
  if (!nonce) return null
  try {
    return `/s/${encodeShareToken(briefId, nonce)}`
  } catch {
    return null
  }
}

export async function mintOrReuseBriefShareToken(params: {
  admin: SupabaseClient
  workspaceId: string
  briefId: string
}): Promise<{ token: string; path: string }> {
  const { admin, workspaceId, briefId } = params
  const { data: runRows, error } = await admin
    .from("task_runs")
    .select("id, created_at")
    .eq("workspace_id", workspaceId)
    .eq("payload->>briefId", briefId)
    .order("created_at", { ascending: true })

  if (error) throw new Error(`task_runs lookup failed: ${error.message}`)
  const runs = ((runRows ?? []) as unknown as RawRunRow[]).map((r) => String(r.id))
  if (runs.length === 0) {
    throw new Error("Run the swarm before creating a shareable receipt.")
  }

  const allEvents = await listEventsForRuns(admin, runs)
  const existingNonce = resolveActiveShareNonce(allEvents, briefId)
  if (existingNonce) {
    const token = encodeShareToken(briefId, existingNonce)
    return { token, path: `/s/${token}` }
  }

  const nonce = mintShareNonceHex()
  await addEvent(admin, runs[0], "swarm_share", {
    briefId,
    nonce,
    active: true,
    sharedAt: new Date().toISOString(),
  })
  const token = encodeShareToken(briefId, nonce)
  return { token, path: `/s/${token}` }
}

export async function revokeBriefShareToken(params: {
  admin: SupabaseClient
  workspaceId: string
  briefId: string
}): Promise<void> {
  const { admin, workspaceId, briefId } = params
  const { data: runRows, error } = await admin
    .from("task_runs")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("payload->>briefId", briefId)
    .order("created_at", { ascending: true })
    .limit(1)

  if (error) throw new Error(`task_runs lookup failed: ${error.message}`)
  const rows = (runRows ?? []) as unknown as RawRunRow[]
  if (rows.length === 0) return
  await addEvent(admin, String(rows[0].id), "swarm_share", {
    briefId,
    active: false,
    revokedAt: new Date().toISOString(),
  })
}

export async function loadPublicSwarmReceipt(
  admin: SupabaseClient,
  token: string,
): Promise<PublicSwarmReceipt | null> {
  const decoded = decodeShareToken(token)
  if (!decoded) return null

  const brief = await getBrief(admin, decoded.briefId)
  if (!brief || (brief.state !== "succeeded" && brief.state !== "failed")) {
    return null
  }

  const { data: runRows, error: runErr } = await admin
    .from("task_runs")
    .select("id, agent_key, status, model, budget_cents, spent_cents, output, error, created_at")
    .eq("workspace_id", brief.workspaceId)
    .eq("payload->>briefId", brief.id)
    .order("created_at", { ascending: true })

  if (runErr || !runRows || runRows.length === 0) return null
  const rawRuns = runRows as unknown as RawRunRow[]
  const runIds = rawRuns.map((r) => String(r.id))

  const allEvents = await listEventsForRuns(admin, runIds)
  const activeNonce = resolveActiveShareNonce(allEvents, brief.id)
  if (!activeNonce || !verifyShareNonce(activeNonce, decoded.nonceHex)) {
    return null
  }

  const eventsByRun = new Map<string, RunEvent[]>()
  for (const ev of allEvents) {
    const list = eventsByRun.get(ev.runId)
    if (list) list.push(ev)
    else eventsByRun.set(ev.runId, [ev])
  }

  const { data: agentRows } = await admin
    .from("agents")
    .select("runtime_agent_key, display_name")
    .eq("workspace_id", brief.workspaceId)

  const agentNames = new Map<string, string>()
  for (const row of (agentRows ?? []) as unknown as Array<Record<string, unknown>>) {
    const k = typeof row.runtime_agent_key === "string" ? row.runtime_agent_key : ""
    const n = typeof row.display_name === "string" ? row.display_name.trim() : ""
    if (k && n) agentNames.set(k, n)
  }

  let spentCents = 0
  const specialists: PublicReceiptSpecialist[] = rawRuns.map((r) => {
    const runId = String(r.id)
    const agentKey = String(r.agent_key ?? "specialist")
    const runSpent = typeof r.spent_cents === "number" && Number.isFinite(r.spent_cents) ? r.spent_cents : 0
    const runBudget = typeof r.budget_cents === "number" && Number.isFinite(r.budget_cents) ? r.budget_cents : 0
    spentCents += runSpent

    const events = eventsByRun.get(runId) ?? []
    const toolSteps: PublicReceiptToolStep[] = []
    let servedModel: string | null = typeof r.model === "string" ? r.model : null

    for (const ev of events) {
      const detail = unwrapEventDetail(ev)
      if (ev.kind === "tool_call") {
        const tool = typeof detail.tool === "string" ? detail.tool.trim() : ""
        const label = typeof detail.label === "string" && detail.label.trim() ? detail.label.trim() : tool
        if (tool || label) {
          toolSteps.push({
            tool: tool || "tool",
            label: (label || tool).slice(0, 180),
            createdAt: ev.createdAt,
          })
        }
      } else if (ev.kind === "completed") {
        if (typeof detail.servedModel === "string" && detail.servedModel.trim()) {
          servedModel = detail.servedModel.trim()
        } else if (typeof detail.model === "string" && detail.model.trim()) {
          servedModel = detail.model.trim()
        }
      }
    }

    return {
      agentKey,
      agentName:
        agentNames.get(agentKey) ??
        SPECIALIST_LABELS[agentKey] ??
        agentKey.charAt(0).toUpperCase() + agentKey.slice(1),
      status: (r.status as RunStatus) ?? "succeeded",
      servedModel,
      spentCents: runSpent,
      budgetCents: runBudget,
      output: typeof r.output === "string" && r.output.trim() ? r.output.trim() : null,
      toolSteps,
    }
  })

  const runIdsByBrief = new Map<string, string[]>([[brief.id, runIds]])
  const fallbackByBrief = new Map<string, FallbackSynthesisInput>([
    [
      brief.id,
      {
        briefId: brief.id,
        goal: brief.goal,
        context: brief.context || undefined,
        runs: specialists.map((s) => ({
          agentKey: s.agentKey,
          agentName: s.agentName,
          status: s.status,
          output: s.output,
          error: null,
        })),
      },
    ],
  ])
  const syntheses = await loadBriefSyntheses(admin, runIdsByBrief, fallbackByBrief).catch(
    () => new Map<string, ChiefSynthesisEnvelope>(),
  )

  return {
    goal: brief.goal,
    state: brief.state,
    budgetCents: brief.budgetCents,
    spentCents,
    createdAt: brief.createdAt,
    finishedAt: brief.finishedAt,
    synthesis: syntheses.get(brief.id) ?? null,
    outputSummary: brief.outputSummary ?? null,
    specialists,
    economics: rollupRunEventsEconomics(allEvents),
  }
}
