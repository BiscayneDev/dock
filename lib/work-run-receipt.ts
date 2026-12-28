import type { TaskRun } from "./queue"
import { readDeepLinkId } from "./dock-deep-links.ts"
import { classifyRunFailure } from "./run-economics.ts"
import { EMPTY_DELIVERABLE_ERROR, NO_PROPOSAL_ERROR } from "./run-output-pure.ts"

const reasons = {
  prior_attempt: "Queued after an earlier attempt. This does not undo earlier work.",
  rate_limit: "The worker reported a provider usage limit.",
  provider_overloaded: "The worker reported provider overload.",
  upstream_5xx: "The worker reported an upstream service failure.",
  timeout: "The worker reported a timeout.",
  network: "The worker reported a connection problem.",
  lease_lost: "The worker lease was lost.",
  device_offline: "The execution device was offline.",
  budget_exceeded: "The worker reported a budget or quota limit.",
  model_unconfigured: "No configured model was available to the worker.",
  empty_prompt: "The worker reported an empty request.",
  rejected_by_owner: "The owner rejected the request.",
  no_paired_device: "No paired execution device was available.",
  invalid_or_denied: "The worker reported an invalid or denied request.",
  empty_deliverable: "No text or staged change was delivered.",
  no_pr_staged: "No draft pull request was staged.",
} as const
export type RunReason = keyof typeof reasons

/** Only a finite category, never the worker's potentially private raw error. */
export function runReason(run: Pick<TaskRun,"status"|"attempts"|"error">): RunReason | null {
  if (run.status === "queued" && run.attempts > 0) return "prior_attempt"
  if (run.status !== "failed" && run.status !== "cancelled") return null
  if (run.error === EMPTY_DELIVERABLE_ERROR) return "empty_deliverable"
  if (run.error === NO_PROPOSAL_ERROR) return "no_pr_staged"
  if (!run.error) return null
  const {code} = classifyRunFailure(run.error)
  return Object.hasOwn(reasons, code) ? code as RunReason : null
}

export function reasonText(reason: unknown): string | null {
  return typeof reason === "string" && Object.hasOwn(reasons,reason) ? reasons[reason as RunReason] : null
}

export function canFollowRun(status: unknown): boolean {
  return status === "queued" || status === "leased" || status === "running" || status === "awaiting_approval"
}

export function runStatusText(status: unknown): string {
  switch (status) {
    case "queued": return "Waiting for a worker."
    case "leased": return "A worker has claimed this run. Execution may have started."
    case "running": return "The recorded status is running."
    case "awaiting_approval": return "Waiting for a decision."
    case "succeeded": return "The worker marked this run complete. Review the saved output."
    case "failed": return "Work ended without success. Check prior actions before sending the request again."
    case "cancelled": return "The run is cancelled. Any earlier actions have not been undone by this status."
    default: return "The execution state is not recognized."
  }
}

/** Do not pick an arbitrary approval among several, or use an expired or foreign receipt. */
export function pendingDecisionId(rows: unknown, scope: {runId:string; workspaceId:string; ownerId:string}, now: number): string | null {
  if (!Array.isArray(rows) || rows.length !== 1) return null
  const row = rows[0]
  if (!row || row.requested_by_run !== scope.runId || row.workspace_id !== scope.workspaceId ||
      row.owner_id !== scope.ownerId || row.status !== "pending" ||
      !(row.expires_at === null || (typeof row.expires_at === "string" && Date.parse(row.expires_at) > now))) return null
  return readDeepLinkId(row.id)
}
