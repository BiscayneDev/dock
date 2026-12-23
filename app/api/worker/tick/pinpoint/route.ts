import { randomUUID } from "node:crypto"
import { authorized } from "@/lib/cron-auth"
import { adminClient } from "@/lib/tenancy"
import { getDecision } from "@/app/api/decisions/store"
import { getRun } from "@/lib/queue"
import { findGithubProposalForDecision } from "@/lib/github-proposals-server"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import { fixtures, hash } from "@/lib/pinpoint-fixtures"
import { traceRegression } from "@/lib/pinpoint-sandbox"
import { sanitizeVerification } from "@/lib/builder-verification"

export const dynamic = "force-dynamic"
export const maxDuration = 240
type DB = ReturnType<typeof adminClient>
type Job = { decisionId: string; repo: string; base: string; fix: string; attempt?: number; until?: string }

async function verify(db: DB, runId: string, job: Job) {
  const { decisionId, repo, base, fix } = job
  const [run, decision] = await Promise.all([getRun(db, runId), getDecision(db, decisionId)])
  if (
    !run ||
    run.status !== "succeeded" ||
    !run.output?.trim() ||
    run.agentKey !== "builder" ||
    run.payload.tinker ||
    !decision ||
    decision.requestedByRun !== runId ||
    decision.workspaceId !== run.workspaceId ||
    decision.ownerId !== run.ownerId ||
    decision.status !== "approved"
  )
    return { reason: "ineligible_run" }
  const { workspaceId, ownerId } = run
  const [owner, target, executed, approval] = await Promise.all([
    db.from("workspaces").select("id").eq("id", workspaceId).eq("owner_id", ownerId).maybeSingle(),
    db
      .from("beacon_targets")
      .select("repo_id")
      .eq("repo", repo)
      .eq("workspace_id", workspaceId)
      .eq("owner_id", ownerId)
      .maybeSingle(),
    db
      .from("task_run_events")
      .select("id")
      .eq("kind", "github_executed")
      .eq("run_id", runId)
      .contains("data", { decisionId, repo, base, fix, kind: "pr" })
      .maybeSingle(),
    findGithubProposalForDecision(db, decision),
  ])
  if (owner.error || target.error || executed.error) throw Error("read_failed")
  if (
    !owner.data ||
    !target.data ||
    !executed.data ||
    !approval ||
    approval.currentHash !== decision.artifactHash ||
    approval.proposal.kind !== "pr" ||
    approval.proposal.repo !== repo
  )
    return { reason: "approval_mismatch" }
  const { token } = await resolveWorkspaceGithubRuntimeConfig(db, { workspaceId, ownerId })
  if (!token) return { reason: "github_disconnected" }
  const input = await fixtures(approval.proposal, base, fix, token)
  if (!input) return { reason: "commit_mismatch" }
  const {
    before,
    after,
    spec: { scenario, fn, summary },
    patchHash,
  } = input
  const result = await traceRegression(before, after, scenario, fn)
  if (!result.verified) return { reason: result.reason ?? "runner_error" }
  const checks = sanitizeVerification({
    repo,
    base,
    fix,
    scenario,
    fn,
    summary,
    patchHash,
    toolVersion: "2.0.0",
    before: result.before,
    after: result.after,
    scenarioHash: result.scenarioHash,
  })
  if (!checks) return { reason: "invalid_evidence" }
  return { checks, outputHash: hash(run.output), tokenId: "cloud:pinpoint", decisionId }
}

export async function GET(request: Request) {
  if (authorized(request) !== true) return new Response(null, { status: 401 })
  const db = adminClient()
  const events = () => db.from("task_run_events")
  const available = () => "data->>until.is.null,data->>until.lt." + new Date().toISOString()
  const { data: row, error } = await events()
    .select("id,run_id,data")
    .eq("kind", "pinpoint_request")
    .or(available())
    .order("created_at")
    .limit(1)
    .maybeSingle()
  if (error) return new Response(null, { status: 503 })
  if (!row) return Response.json({ processed: 0 })
  // Compare-and-set on the existing event. A crashed invocation loses its
  // lease after the function timeout and cannot overwrite its successor.
  const job: Job = row.data
  const attempt = (job.attempt ?? 0) + 1
  const lease = randomUUID()
  const claim = await events()
    .update({ data: { ...job, lease, attempt, until: new Date(Date.now() + 300000).toISOString() } })
    .eq("id", row.id)
    .eq("kind", "pinpoint_request")
    .or(available())
    .select("id")
    .maybeSingle()
  if (claim.error) return new Response(null, { status: 503 })
  if (!claim.data) return Response.json({ processed: 0 })
  const result =
    attempt > 3
      ? { reason: "retry_limit" }
      : await verify(db, row.run_id, job).catch(() => ({ reason: "worker_error" }))
  const retry =
    "reason" in result && attempt < 3 && /^(sandbox_|worker_error|runner_error)/.test(result.reason ?? "")
  const update = retry
    ? {
        data: {
          ...job,
          attempt,
          until: new Date(Date.now() + 60000 * attempt).toISOString(),
          reason: result.reason,
        },
      }
    : { kind: "checks" in result ? "builder_verification" : "pinpoint_unverified", data: result }
  const saved = await events().update(update).eq("id", row.id).eq("data->>lease", lease).select("id").single()
  return Response.json({ processed: saved.error ? 0 : 1 }, { status: saved.error ? 503 : 200 })
}
