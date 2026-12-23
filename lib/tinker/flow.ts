import { artifactHash } from "../decisions.ts"
import { key } from "./stable-id.ts"

export type Action = {
  rank: number
  project: string
  action: string
  status: string
  owner: string
  notes: string
  due: string
  activity?: ReturnType<typeof weekActivity>
  github?: string
  crewNote?: string
  decision?: string
  verdict?: string
}
export type Scope = {
  workspaceId: string
  ownerId: string
  canvasId: string
  toolId: string
}
export type Update = {
  rank: number
  revision: number
  note: string
  requestStart: boolean
}
export const updatePrompt =
  "Review live GitHub evidence and update a weekly action."
export const updateSchema: import("json-schema").JSONSchema7 = {
  type: "object",
  additionalProperties: false,
  properties: {
    canvasId: { type: "string" },
    toolId: { type: "string" },
    revision: { type: "integer" },
    rank: { type: "integer" },
    note: { type: "string", maxLength: 600 },
    requestStart: { type: "boolean" },
  },
  required: ["canvasId", "toolId", "revision", "rank", "note", "requestStart"],
}
export const updateDescription =
  "Only when asked to update a connected weekly tracker, use tinker_records first. Save a short factual crew note for one rank. Set requestStart to propose moving an open action into progress via owner Inbox. No direct status changes."
export function refFor(s: Scope, rank: number) {
  return ["tinker", s.canvasId, s.toolId, rank].join(":")
}
export function fingerprint(s: Scope, r: Action) {
  const { rank, project, action, status, owner, notes, due, crewNote } = r
  return artifactHash({
    ref: refFor(s, rank),
    project,
    action,
    status,
    owner,
    notes,
    due,
    crewNote,
    next: "In progress",
  })
}
export function propose(
  s: Scope,
  r: Action,
  note: string,
  requestStart: boolean,
  run: string,
) {
  if (
    typeof note !== "string" ||
    !note.trim() ||
    note.length > 600 ||
    typeof requestStart !== "boolean" ||
    r.status === "Done"
  )
    throw Error("Invalid update")
  if (r.decision && r.verdict === "pending")
    throw Error("Resolve the existing decision first")
  const next = { ...r, crewNote: note.trim() }
  if (!requestStart || r.status !== "Open") return { next }
  const hash = fingerprint(s, next)
  const id = key([s.workspaceId, s.ownerId, run, hash].join("/"))
  next.decision = id
  next.verdict = "pending"
  return {
    next,
    decision: {
      id,
      workspace_id: s.workspaceId,
      owner_id: s.ownerId,
      kind: "approval",
      title: ("Start " + r.project + "?").slice(0, 275),
      summary: (
        "Move this tracker action from Open to In progress. No GitHub changes.\n\n" +
        r.action +
        "\n\nCrew · " +
        note.trim()
      ).slice(0, 1999),
      artifact_ref: refFor(s, r.rank),
      artifact_hash: hash,
      status: "pending",
      options: [],
      reason: "Only the status in Weekly actions will change.",
    },
  }
}
export function applyVerdict(
  s: Scope,
  r: Action,
  id: string,
  hash: string,
  approve: boolean,
) {
  if (r.decision !== id || r.verdict !== "pending")
    throw Error("Decision changed")
  if (approve && (r.status !== "Open" || fingerprint(s, r) !== hash))
    throw Error("Action changed")
  return {
    ...r,
    verdict: approve ? "approved" : "changes requested",
    status: approve ? "In progress" : r.status,
  }
}
export function repoNames(names: string[], rows: Action[]) {
  const allowed = new Set(
    names.filter(
      (n) =>
        /^[a-z\d-]+\/[a-z\d._-]+$/i.test(n) &&
        !n.endsWith("/..") &&
        !n.endsWith("/."),
    ),
  )
  return [
    ...new Set(rows.map((r) => r.project).filter((p) => allowed.has(p))),
  ].slice(0, 4)
}
export function githubLine(
  sha: string,
  date: string,
  open: number,
  prs: number,
) {
  if (
    !/^[a-f0-9]{40}$/i.test(sha) ||
    !Number.isInteger(open) ||
    !Number.isInteger(prs) ||
    !Number.isFinite(Date.parse(date))
  )
    throw Error("Missing GitHub fields")
  return (
    "GitHub · " +
    sha.slice(0, 7) +
    " · " +
    date.slice(0, 10) +
    " · " +
    open +
    " open issues + PRs · " +
    prs +
    (prs === 100 ? "+" : "") +
    " PRs"
  )
}

// UTC calendar buckets, oldest first. A full page may represent only part of the week.
export function weekActivity(commits: {commit:{committer:{date:string};message?:string}}[],now=new Date()){
  const end=Date.parse(now.toISOString().slice(0,10))
  const days=Array<number>(7).fill(0)
  for(const c of commits){
    const index=6-(end-Date.parse(c.commit.committer.date.slice(0,10)))/86400000
    if(Number.isInteger(index)&&index>=0&&index<=6)days[index]++
  }
  return {days,through:now.toISOString().slice(0,10),limited:commits.length===100&&days.reduce((a,b)=>a+b,0)===100,
    latest:(commits[0]?.commit.message||"").split("\n")[0].slice(0,140)}
}
