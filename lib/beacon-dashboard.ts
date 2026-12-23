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

export function dashboard(rows: Row[], workspace: string, owner: string) {
  const ratings = rows.map((r) => evaluate(r, workspace, owner))
  const checks = rows.map((row, i) => assess(row, row.signals ?? {}, ratings[i]))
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
  const { data, error } = await db
    .rpc("beacon_outcomes", { p_workspace: workspace, p_owner: owner })
    .abortSignal(AbortSignal.timeout(6000))
  if (error || !Array.isArray(data)) throw Error("Comparison data unavailable")
  return dashboard(data, workspace, owner)
}
