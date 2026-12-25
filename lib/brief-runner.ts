import type { SupabaseClient } from "@supabase/supabase-js"
import { DEFAULT_LEASE_SECONDS, type TaskRun } from "@/lib/queue"
import { processRun } from "@/lib/worker"
import { fixtureWorkspace } from "./specialist-fixture.ts"
import { runAndPersistChiefSynthesis } from "@/lib/swarm-synthesis-server"
import {
  MAX_RUNS_PER_WAVE,
  allTerminal,
  isPendingStatus,
  planReadyRuns,
  referencedRunIds,
  runnerRunFromRow,
  type RunnerRunLike,
} from "@/lib/brief-runner-rules"

// Durable brief execution. Approval used to only flip the brief to `approved` and insert queued
// runs; the browser's /api/swarm/stream POST or the 3-runs/min cron was what actually worked them.
// This module closes that gap server-side: after approveBrief returns, the route schedules
// executeApprovedBrief via after(), which claims the brief's queued runs itself (the conditional
// UPDATE is the lock, never claimNext) and works them in dependency waves.

export interface ExecuteApprovedBriefArgs {
  briefId: string
  workspaceId: string
  ownerId: string
  /** Absolute wall-clock deadline (ms since epoch). Defaults to 240s from call time. */
  deadlineMs?: number
}

const DEFAULT_BRIEF_DEADLINE_MS = 240_000
/** How long a wave may idle waiting on runs another worker holds, before giving up. */
const WAIT_FOR_OTHERS_MS = 2_000
const MAX_WAVES = 40
const ROW_COLUMNS =
  "id, workspace_id, owner_id, project_id, agent_id, agent_key, target, status, payload, model, budget_cents, spent_cents, lease_owner, lease_until, attempts, max_attempts, output, error, created_at, updated_at, started_at, finished_at, acting_as, actor_kind, actor_ref"

type RunRow = Record<string, unknown>

function rowToTaskRun(row: RunRow): TaskRun {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    ownerId: row.owner_id as string,
    projectId: (row.project_id as string | null) ?? null,
    agentId: (row.agent_id as string | null) ?? null,
    agentKey: row.agent_key as string,
    target: row.target as TaskRun["target"],
    status: row.status as TaskRun["status"],
    payload: (row.payload as Record<string, unknown>) ?? {},
    model: (row.model as string | null) ?? null,
    budgetCents: row.budget_cents as number,
    spentCents: row.spent_cents as number,
    leaseOwner: (row.lease_owner as string | null) ?? null,
    leaseUntil: (row.lease_until as string | null) ?? null,
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    output: (row.output as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    startedAt: (row.started_at as string | null) ?? null,
    finishedAt: (row.finished_at as string | null) ?? null,
    actingAs: (row.acting_as as string | null) ?? null,
    actorKind: row.actor_kind as TaskRun["actorKind"],
    actorRef: (row.actor_ref as string | null) ?? null,
  }
}

function newWorkerId(): string {
  const stamp = `brief-${process.env.VERCEL_DEPLOYMENT_ID ?? "local"}-${process.pid}-${Date.now()}`
  return stamp.slice(0, 200)
}

function toRunnerRuns(rows: RunRow[]): RunnerRunLike[] {
  return rows.map((row) => runnerRunFromRow({ id: String(row.id), status: String(row.status), payload: row.payload }))
}

async function loadBriefRuns(admin: SupabaseClient, workspaceId: string, briefId: string): Promise<RunRow[]> {
  const { data, error } = await admin
    .from("task_runs")
    .select(ROW_COLUMNS)
    .eq("workspace_id", workspaceId)
    .contains("payload", { briefId })
    .order("created_at", { ascending: true })
  if (error) throw new Error(`brief runs: ${error.message}`)
  return (data ?? []) as RunRow[]
}

async function loadStatuses(
  admin: SupabaseClient,
  workspaceId: string,
  runIds: string[],
): Promise<Record<string, string>> {
  const statuses: Record<string, string> = {}
  if (runIds.length === 0) return statuses
  const { data, error } = await admin
    .from("task_runs")
    .select("id, status")
    .eq("workspace_id", workspaceId)
    .in("id", runIds)
  if (error) throw new Error(`run statuses: ${error.message}`)
  for (const row of (data ?? []) as Array<Record<string, unknown>>) {
    statuses[String(row.id)] = String(row.status)
  }
  return statuses
}

/**
 * Atomically leases one queued run for this worker. Returns the full row when this caller won
 * the conditional UPDATE, null when another caller already took it (or it left `queued`).
 */
async function claimQueuedRun(
  admin: SupabaseClient,
  workspaceId: string,
  run: RunnerRunLike,
  workerId: string,
): Promise<RunRow | null> {
  const nowIso = new Date().toISOString()
  const leaseUntilIso = new Date(Date.now() + DEFAULT_LEASE_SECONDS * 1000).toISOString()
  const { data: current } = await admin
    .from("task_runs")
    .select("attempts, started_at, payload")
    .eq("id", run.id)
    .eq("workspace_id", workspaceId)
    .maybeSingle()
  if (current?.payload && Object.hasOwn(current.payload, "specialistReceipt")) {
    if (fixtureWorkspace("dispatch") !== workspaceId) return null
    const result = await admin.rpc("claim_specialist_v1", {
      p_workspace: workspaceId, p_run: run.id, p_worker: workerId, p_lease_seconds: DEFAULT_LEASE_SECONDS,
    })
    return !result.error && result.data?.length === 1 ? result.data[0] : null
  }
  const prevAttempts = typeof current?.attempts === "number" ? (current.attempts as number) : 0
  const prevStartedAt = (current?.started_at as string | null) ?? null

  const { data: leased, error } = await admin
    .from("task_runs")
    .update({
      status: "leased",
      lease_owner: workerId,
      lease_until: leaseUntilIso,
      attempts: prevAttempts + 1,
      started_at: prevStartedAt ?? nowIso,
      updated_at: nowIso,
    })
    .eq("id", run.id)
    .eq("workspace_id", workspaceId)
    .eq("status", "queued")
    .select(ROW_COLUMNS)
  if (error) return null
  const rows = (leased ?? []) as RunRow[]
  // One row returned means this caller holds the lease. Anything else: someone else won.
  return rows.length === 1 ? rows[0] : null
}

/**
 * Executes every queued cloud run belonging to an approved brief, in dependency waves.
 * Idempotent: two concurrent callers cannot claim the same run, and a later call that finds
 * nothing queued is a cheap no-op. Never throws.
 */
export async function executeApprovedBrief(
  admin: SupabaseClient,
  args: ExecuteApprovedBriefArgs,
): Promise<void> {
  const { briefId, workspaceId, ownerId } = args
  const deadlineMs = args.deadlineMs ?? Date.now() + DEFAULT_BRIEF_DEADLINE_MS
  const workerId = newWorkerId()
  try {
    let claimedAny = false
    let waves = 0

    while (Date.now() < deadlineMs && waves < MAX_WAVES) {
      waves += 1
      const rows = await loadBriefRuns(admin, workspaceId, briefId)
      const runs = toRunnerRuns(rows)
      if (allTerminal(runs)) break

      const depIds = referencedRunIds(runs).filter((id) => !runs.some((r) => r.id === id))
      const statuses = await loadStatuses(admin, workspaceId, depIds)
      for (const row of rows) statuses[String(row.id)] = String(row.status)

      const ready = planReadyRuns(runs, statuses, MAX_RUNS_PER_WAVE)
      if (ready.length === 0) {
        // Nothing claimable: either another worker holds the pending runs (wait, then re-check)
        // or every remaining run is blocked on a dependency that will never succeed this call.
        const blockedOnlyByOthers = runs.some((r) => r.status === "leased" || r.status === "running")
        if (!blockedOnlyByOthers) break
        const wait = Math.min(WAIT_FOR_OTHERS_MS, deadlineMs - Date.now())
        if (wait <= 0) break
        await new Promise((resolve) => setTimeout(resolve, wait))
        continue
      }

      const claims = await Promise.all(ready.map((id) => claimQueuedRun(admin, workspaceId, { id, status: "queued", dependsOnRunIds: null }, workerId)))
      const claimedRows = claims.filter((r): r is RunRow => r !== null)
      if (claimedRows.length === 0) {
        // Every candidate was stolen between the read and the UPDATE. Re-check rather than spin.
        continue
      }
      claimedAny = true
      await Promise.all(
        claimedRows.map(async (row) => {
          const run = rowToTaskRun(row)
          try {
            await processRun(admin, run, { workerId, maxRuns: 1, deadlineMs })
          } catch (error) {
            // processRun owns terminal bookkeeping; a throw here means the run is stuck leased.
            // Leave it for lease expiry and keep the wave moving.
            console.warn(`brief-runner: run ${run.id} failed: ${error instanceof Error ? error.message : "unknown"}`)
          }
        }),
      )
    }

    if (!claimedAny) return
    const finalRows = await loadBriefRuns(admin, workspaceId, briefId)
    const finalRuns = toRunnerRuns(finalRows)
    // Guard: synthesis only after every run for the brief is terminal. A run still
    // queued/leased/running (another caller, a retry) means "not yet".
    if (finalRuns.length === 0) return
    if (finalRuns.some((r) => isPendingStatus(r.status))) return
    await runAndPersistChiefSynthesis({ admin, briefId, workspaceId, ownerId })
  } catch (error) {
    console.warn(`brief-runner: ${error instanceof Error ? error.message.slice(0, 200) : "execution failed"}`)
  }
}
