export type WorkbenchFilter = "all" | "attention" | "active" | "finished"

export type WorkbenchBrief = {
  id: string
  goal: string
  projectName: string | null
  state: "proposed" | "approved" | "running" | "succeeded" | "failed" | "cancelled"
  assignments: readonly unknown[]
  runs: readonly {status: string}[]
}

export function workbenchPhase(brief: WorkbenchBrief): {group: Exclude<WorkbenchFilter,"all">; label: string; rank: number} {
  if (brief.state === "cancelled") return {group:"finished",label:"Cancelled",rank:6}
  if (brief.runs.some(run => run.status === "awaiting_approval")) return {group:"attention",label:"Needs approval",rank:0}
  if (brief.state === "proposed") return {group:"attention",label:"Proposed",rank:1}
  if (brief.state === "failed") return {group:"attention",label:"Failed",rank:3}
  if (brief.state === "succeeded") return {group:"finished",label:"Completed",rank:5}
  if (brief.runs.some(run => run.status === "running" || run.status === "leased")) return {group:"active",label:"Running",rank:2}
  if (brief.runs.length && brief.runs.every(run => run.status === "queued")) return {group:"active",label:"Queued",rank:4}
  return {group:"active",label:brief.state === "approved" ? "Approved" : "Updating",rank:4}
}

export function workbenchRows<T extends WorkbenchBrief>(briefs: readonly T[], filter: WorkbenchFilter, search: string): T[] {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return briefs
    .filter(brief => filter === "all" || workbenchPhase(brief).group === filter)
    .filter(brief => {
      const haystack = (brief.goal + " " + (brief.projectName ?? "")).toLocaleLowerCase()
      return terms.every(term => haystack.includes(term))
    })
    .sort((a,b) => workbenchPhase(a).rank - workbenchPhase(b).rank)
}

export function workbenchProgress(brief: WorkbenchBrief): string {
  const total = Math.max(brief.assignments.length, brief.runs.length)
  if (!total) return "No specialist runs"
  const recorded = brief.runs.filter(run => run.status === "succeeded").length
  return brief.state === "proposed" ? total + (total === 1 ? " specialist" : " specialists") : `${recorded}/${total} recorded complete`
}

/** Only a completed, still-current, scope-confirmed GET can permit the legacy
 * onboarding proposal. A cancelled history entry is not existing live work. */
export function canAutoStageArrival(snapshot: {seq:number; briefs: readonly {state:string;projectId:string|null}[]} | null, latestSeq:number, projectId:string|null): boolean {
  return snapshot !== null && snapshot.seq === latestSeq &&
    !snapshot.briefs.some(brief=>brief.state !== "cancelled" && (!projectId || brief.projectId === projectId))
}
