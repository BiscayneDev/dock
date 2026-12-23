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
  kind?: "builder_verification" | "pinpoint_request" | "pinpoint_unverified"
  data: { outputHash?: string; tokenId?: string; checks?: unknown; reason?: unknown } | null
  task_runs: { output: string | null; actor_ref: string | null }
}

type Incomplete = { auto: "unknown" | "fail"; reason: string }
class VerificationHistory extends Map<string, Proof> {
  incomplete = new Map<string, Incomplete>()
}

function incomplete(reason: unknown): Incomplete {
  switch (reason) {
    case "pending":
      return { auto: "unknown", reason: "The cloud regression check is pending." }
    case "after_failed":
      return { auto: "fail", reason: "The same test failed on the proposed fix." }
    case "missing_scenario":
      return { auto: "unknown", reason: "No regression test was supplied for this change." }
    case "invalid_commits":
      return { auto: "unknown", reason: "The two code versions could not be confirmed." }
    case "expected_assertion_missing":
      return { auto: "unknown", reason: "The test did not reproduce the original issue." }
    case "before_trace_missing":
    case "after_trace_missing":
    case "function_moved":
      return { auto: "unknown", reason: "Pinpoint could not confirm the same function ran in both versions." }
    default:
      return { auto: "unknown", reason: "Pinpoint could not verify this version of the fix." }
  }
}

// Read newest first. A stale or malformed latest report invalidates earlier reports.
export function verifiedProofs(events: VerificationEvent[]) {
  const seen = new Set<string>()
  const proofs = new VerificationHistory()
  for (const { run_id, kind = "builder_verification", data, task_runs: run } of events) {
    if (seen.has(run_id)) continue
    seen.add(run_id)
    if (kind !== "builder_verification") {
      proofs.incomplete.set(run_id, incomplete(kind === "pinpoint_request" ? "pending" : data?.reason))
      continue
    }
    // A mismatched or malformed receipt must never fall back to a critic pass.
    proofs.incomplete.set(run_id, incomplete(null))
    if (
      !run.output?.trim() ||
      typeof data?.tokenId !== "string" ||
      !data.tokenId.trim() ||
      data.tokenId === run.actor_ref ||
      data.outputHash !== createHash("sha256").update(run.output).digest("hex")
    )
      continue
    const checks = sanitizeVerification(data.checks)
    if (!checks) continue
    const { repo, base, fix, fn, scenario, summary, toolVersion } = checks
    const source = data.tokenId === "cloud:pinpoint" ? "cloud" : "workspace"
    proofs.incomplete.delete(run_id)
    proofs.set(run_id, { source, repo, base, fix, fn, scenario, summary, toolVersion })
  }
  return proofs
}

export function dashboard(rows: Row[], workspace: string, owner: string, proofs = new VerificationHistory()) {
  const ratings = rows.map((r) => evaluate(r, workspace, owner))
  // Keep the original assessment for unrelated tools, skills and documents.
  // A regression receipt establishes only that one scenario was verified.
  const failures = new Set<string>()
  const assessments = rows.map((row, i) => {
    const result = assess(row, row.signals ?? {}, ratings[i])
    if (row.agent !== "builder" || row.surface !== "Work" || result.excluded) return result
    const issue = proofs.incomplete.get(row.id)
    if (issue?.auto === "fail") failures.add(row.id)
    if (result.auto === "fail") return result
    return issue ? { ...result, ...issue, check: "Pinpoint regression" } : result
  })
  const verifiedRepos = new Set<string>()
  const checks = rows.map((row, i) => {
    const result = assessments[i]
    if (
      row.agent !== "builder" ||
      row.surface !== "Work" ||
      row.status !== "succeeded" ||
      result.excluded ||
      result.auto === "fail" ||
      row.negative ||
      ratings[i] === false ||
      result.check === "Tool execution"
    )
      return result
    const proof = proofs.get(row.id)
    if (!proof) return result
    verifiedRepos.add(proof.repo.toLowerCase())
    // A trace establishes the result of one test even during an outage. It
    // cannot substitute for the missing review or approve the rest of the PR.
    if (result.critic === "unavailable") {
      return {
        ...result,
        proof,
        reason: "The automated reviewer was unavailable. Pinpoint reproduced the issue and verified the fix for this test only.",
      }
    }
    return {
      ...result,
      proof,
      auto: "pass" as const,
      check: "Pinpoint regression",
      reason: proof.source === "cloud"
        ? "The cloud runner reproduced the issue and passed the same test with the fix."
        : "The workspace runner reproduced the issue and passed the same test with the fix.",
    }
  })
  const report = beaconReport(
    rows.map((r, i) => ({
      ...r,
      assessment: assessments[i],
      positive: ratings[i] === true,
      negative: r.negative || ratings[i] === false,
    })),
    rows.length,
    { wins: verifiedRepos.size, failures: failures.size },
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
      .select("run_id,kind,data,task_runs!inner(output,actor_ref)")
      .in("kind", ["builder_verification", "pinpoint_request", "pinpoint_unverified"])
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
