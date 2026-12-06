// Pure, import-free planning rules for durable brief execution (lib/brief-runner.ts).
// No imports so `node --test` can load this file directly under Node's type stripping.

/** Most runs started in one wave. Keeps a fan-out brief from stampeding the inference gateway. */
export const MAX_RUNS_PER_WAVE = 4

/** Statuses that mean a worker still owns or owes work for the run. */
export const PENDING_RUN_STATUSES = ["queued", "leased", "running"] as const

export type PendingRunStatus = (typeof PENDING_RUN_STATUSES)[number]

/** The minimum a run row must expose to be planned in a wave. */
export interface RunnerRunLike {
  id: string
  status: string
  dependsOnRunIds: string[] | null
}

/** A status map keyed by run id, as read fresh from task_runs. */
export type RunStatusMap = Record<string, string>

export function isPendingStatus(status: string): boolean {
  return (PENDING_RUN_STATUSES as readonly string[]).includes(status)
}

/**
 * Reads `payload.dependsOnRunIds` from a raw task_runs payload.
 * Missing/empty/wrong-typed values mean "no dependencies" (ready immediately).
 */
export function dependencyIdsFromPayload(payload: unknown): string[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const raw = (payload as Record<string, unknown>).dependsOnRunIds
  if (!Array.isArray(raw)) return null
  const ids = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
  return ids.length > 0 ? ids : null
}

/** Maps a task_runs row (id/status/payload) to the shape the planner needs. */
export function runnerRunFromRow(row: {
  id: string
  status: string
  payload?: unknown
}): RunnerRunLike {
  return {
    id: row.id,
    status: row.status,
    dependsOnRunIds: dependencyIdsFromPayload(row.payload),
  }
}

/** Every distinct dependency id referenced by the runs (used to batch the status lookup). */
export function referencedRunIds(runs: readonly RunnerRunLike[]): string[] {
  const ids = new Set<string>()
  for (const run of runs) {
    for (const dep of run.dependsOnRunIds ?? []) ids.add(dep)
  }
  return [...ids]
}

/**
 * Picks the ids of queued runs whose dependencies have all succeeded, capped at `limit`.
 * A run with no dependsOnRunIds is ready. A run whose dependency is missing from the
 * status map is not ready: absent data never unlocks work.
 */
export function planReadyRuns(
  runs: readonly RunnerRunLike[],
  statusesById: RunStatusMap,
  limit: number = MAX_RUNS_PER_WAVE,
): string[] {
  const cap = Math.max(0, Math.floor(limit))
  const ready: string[] = []
  for (const run of runs) {
    if (ready.length >= cap) break
    if (run.status !== "queued") continue
    const deps = run.dependsOnRunIds ?? []
    const satisfied = deps.every((id) => statusesById[id] === "succeeded")
    if (!satisfied) continue
    ready.push(run.id)
  }
  return ready
}

/**
 * True when no run is queued/leased/running, i.e. nothing can still produce work for the brief.
 * `awaiting_approval` counts as terminal here: a parked money action needs a human, not this runner.
 */
export function allTerminal(runs: readonly RunnerRunLike[]): boolean {
  return runs.every((run) => !isPendingStatus(run.status))
}
