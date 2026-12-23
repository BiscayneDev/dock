import { createHash } from "node:crypto"
import { sanitizeVerification } from "./builder-verification.ts"
import { assess, type Signals } from "./beacon-quality.ts"
import type { SupabaseClient } from "@supabase/supabase-js"
import { projectWorkReview, type WorkReviewRow } from "./loft/work-review.ts"
import { beaconReport, type Evidence } from "./beacon.ts"
import type { Observation } from "./beacon-trends.ts"

type Row = Evidence & {
  signals?: Signals
  task: string
  cohort: number
  review: Pick<WorkReviewRow, "revision" | "rating" | "lesson" | "output_hash"> | null
}
function evaluate(row: Row, workspace: string, owner: string) {
  if (!row.review) return null
  try {
    const event = projectWorkReview(
      { ...row.review, workspace_id: workspace, actor_id: owner, run_id: row.id, share: true },
      workspace,
    )
    return event.rating === "withdraw" ? null : event.rating === "useful"
  } catch {
    return null
  }
}

type Proof = NonNullable<Observation["proof"]>
type VerificationEvent = {
  run_id: string
  data: { outputHash?: string; tokenId?: string; checks?: unknown } | null
  task_runs: { output: string | null; actor_ref: string | null }
}

// Read newest first. A stale or malformed latest report invalidates earlier reports.
export function verifiedProofs(events: VerificationEvent[]) {
  const seen = new Set<string>()
  const proofs = new Map<string, Proof>()
  for (const { run_id, data, task_runs: run } of events) {
    if (seen.has(run_id)) continue
    seen.add(run_id)
    if (
      !run.output?.trim() ||
      !data?.tokenId ||
      data.tokenId === run.actor_ref ||
      data.outputHash !== createHash("sha256").update(run.output).digest("hex")
    )
      continue
    const checks = sanitizeVerification(data.checks)
    if (!checks) continue
    const { repo, base, fix, fn, scenario, summary, toolVersion } = checks
    proofs.set(run_id, { repo, base, fix, fn, scenario, summary, toolVersion })
  }
  return proofs
}

export function dashboard(rows: Row[], workspace: string, owner: string, proofs = new Map<string, Proof>()) {
  const ratings = rows.map((r) => evaluate(r, workspace, owner))
  const checks = rows.map((row, i) => {
    const result = assess(row, row.signals ?? {}, ratings[i])
    if (
      row.agent !== "builder" ||
      row.surface !== "Work" ||
      row.status !== "succeeded" ||
      result.excluded ||
      result.auto === "fail" ||
      row.negative ||
      ratings[i] === false ||
      result.critic === "unavailable" ||
      result.check === "Tool execution"
    )
      return result
    const proof = proofs.get(row.id)
    if (!proof) return result
    return {
      ...result,
      proof,
      auto: "pass" as const,
      check: "Pinpoint regression",
      reason: "The workspace runner reproduced the issue and passed the same test with the fix.",
    }
  })
  const report = beaconReport(
    rows.map((r, i) => ({
      ...r,
      assessment: checks[i],
      positive: ratings[i] === true,
      negative: ratings[i] === false,
    })),
    rows.length,
  )
  const observations: Observation[] = report.recent.map((run, i) => {
    const row = rows[i]
    const events = row.events ?? []
    const repair =
      row.surface === "Tinker" &&
      events.filter((e) => e.kind === "model_call" && e.data?.role === "builder").length > 1
    return {
      ...checks[i],
      id: run.id,
      agent: run.agent,
      at: run.at,
      status: run.status,
      surface: run.surface,
      task: row.task,
      cohort: row.cohort,
      keys: run.keys,
      usd: run.estimated ? null : run.usd,
      useful: ratings[i],
      clean:
        run.status === "succeeded" &&
        !repair &&
        !events.some((e) => e.kind === "tool_error" || (e.kind === "beacon" && e.data?.error)),
    }
  })
  return { ...report, recent: report.recent.slice(0, 12), observations }
}
export async function dashboardFor(db: SupabaseClient, workspace: string, owner: string) {
  const [{ data, error }, verification] = await Promise.all([
    db
      .rpc("beacon_outcomes", { p_workspace: workspace, p_owner: owner })
      .abortSignal(AbortSignal.timeout(6000)),
    db
      .from("task_run_events")
      .select("run_id,data,task_runs!inner(output,actor_ref)")
      .eq("kind", "builder_verification")
      .eq("task_runs.workspace_id", workspace)
      .eq("task_runs.owner_id", owner)
      .eq("task_runs.agent_key", "builder")
      .eq("task_runs.status", "succeeded")
      .order("created_at", { ascending: false })
      .limit(100)
      .abortSignal(AbortSignal.timeout(2500))
      .overrideTypes<VerificationEvent[], { merge: false }>(),
  ])
  if (error || !Array.isArray(data)) throw Error("Comparison data unavailable")
  return dashboard(data, workspace, owner, verifiedProofs(verification.data ?? []))
}
