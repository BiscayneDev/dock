/**
 * Pure helpers for upstream DAG output handoff, worker HTML artifact resolution,
 * and wave-aware SSE stream scheduling.
 * Zero `@/` imports and explicit `.ts` relative extensions so `node --test` runs directly.
 */

import { delivery, fence } from "./artifact-thread.ts"
import {
  allTerminal,
  MAX_RUNS_PER_WAVE,
  planReadyRuns,
  runnerRunFromRow,
} from "./brief-runner-rules.ts"

const MAX_UPSTREAM_RUN_IDS = 8
const MAX_PER_RUN_OUTPUT_CHARS = 6_000
const MAX_TOTAL_UPSTREAM_CHARS = 14_000
const UPSTREAM_HEADER =
  "UPSTREAM SPECIALIST DELIVERABLES (ground every claim in this verified output; never invent unshipped features):"

export function extractUpstreamRunIds(payload: unknown): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return []
  const raw = (payload as Record<string, unknown>).dependsOnRunIds
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= MAX_UPSTREAM_RUN_IDS) break
  }
  return out
}

export function formatUpstreamContextBlock(
  runs: ReadonlyArray<{ agentKey: string; stepId?: string | null; output: string | null }>,
): string | null {
  const valid = runs
    .map((r) => ({
      agentKey: r.agentKey,
      stepLabel: typeof r.stepId === "string" && r.stepId.trim() ? r.stepId.trim() : r.agentKey,
      trimmedOutput: typeof r.output === "string" ? r.output.trim() : "",
    }))
    .filter((r) => r.trimmedOutput.length > 0)

  if (valid.length === 0) return null

  const sections = valid.map(
    ({ agentKey, stepLabel, trimmedOutput }) =>
      `### Upstream ${stepLabel} (${agentKey})\n${trimmedOutput.slice(0, MAX_PER_RUN_OUTPUT_CHARS)}`,
  )

  return `${UPSTREAM_HEADER}\n\n${sections.join("\n\n")}`.slice(0, MAX_TOTAL_UPSTREAM_CHARS)
}

export function resolveWorkerHtmlArtifact(
  text: string,
  stagedPreviews: ReadonlyArray<{ title: string; html: string }>,
): {
  id: string
  title: string
  html: string
  version: number
  note: string
  fromTool: boolean
  fencedText: string
} | null {
  const staged = stagedPreviews.length > 0 ? [stagedPreviews[stagedPreviews.length - 1]] : []
  const art = delivery(text, staged)
  if (!art) return null
  const fencedText = art.fromTool ? `${text.trim().slice(0, 95_000)}\n\n${fence(art)}`.trim() : text
  return { ...art, fencedText }
}

export function nextStreamWaveAction(
  rows: ReadonlyArray<{ id: string; status: string; payload?: unknown }>,
  maxPerWave = MAX_RUNS_PER_WAVE,
): { kind: "done" } | { kind: "claim"; runIds: string[] } | { kind: "wait" } {
  const mapped = rows.map(runnerRunFromRow)
  if (mapped.length === 0 || allTerminal(mapped)) return { kind: "done" }

  const statusesById: Record<string, string> = {}
  for (const row of rows) {
    statusesById[row.id] = row.status
  }

  const ready = planReadyRuns(mapped, statusesById, maxPerWave)
  if (ready.length > 0) return { kind: "claim", runIds: ready }

  if (mapped.some((r) => r.status === "leased" || r.status === "running")) {
    return { kind: "wait" }
  }

  return { kind: "done" }
}
