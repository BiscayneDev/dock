type Check = { status: string; conclusion: string | null } | null

/** An absent, queued or cancelled check is not evidence of failure. */
export function checkLabel(run: Check): string {
  if (!run) return "No check data"
  if (run.status === "in_progress") return "Running"
  if (run.status === "queued") return "Queued"
  if (run.status === "waiting" || run.status === "pending") return "Waiting"
  if (run.status !== "completed") return "Unknown"
  switch (run.conclusion) {
    case "success": return "Passed"
    case "failure": return "Failed"
    case "timed_out": return "Timed out"
    case "cancelled": return "Cancelled"
    case "action_required": return "Action required"
    case "skipped": return "Skipped"
    case "neutral": return "Neutral"
    default: return "Unknown"
  }
}

export function needsInspection(run: Check): boolean {
  return ["Failed", "Timed out", "Action required"].includes(checkLabel(run))
}
