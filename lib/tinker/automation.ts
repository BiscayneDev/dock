import type { SupabaseClient } from "@supabase/supabase-js"
import { createHash } from "node:crypto"
import { key } from "./stable-id.ts"
import { actionDocument } from "./actions.ts"
import { sharedRows } from "./records.ts"
import {
  applyVerdict,
  propose,
  repoNames,
  githubLine,
  weekActivity,
  type Action,
  type Scope,
  type Update,
} from "./flow.ts"
import { weeklyRows } from "../weekly-review.ts"
import { resolveWorkspaceGithubRuntimeConfig } from "../github-connect-server.ts"
import { maxBoardBytes } from "./board.ts"

function owner(s: Scope) {
  return { workspace_id: s.workspaceId, owner_id: s.ownerId }
}
async function load(db: SupabaseClient, s: Scope) {
  if (
    process.env.DOCK_TINKER_QUEUE !== "1" ||
    s.workspaceId !== process.env.DOCK_TINKER_WORKSPACE ||
    s.toolId !== key(s.canvasId + "/card")
  )
    throw Error("Inactive tracker")
  const scope = { ...owner(s), conversation_id: s.canvasId }
  const [ws, board] = await Promise.all([
    db.from("workspaces").select("owner_id").eq("id", s.workspaceId).single(),
    db.from("tinker_boards").select("revision,snapshot").match(scope).single(),
  ])
  if (ws.data?.owner_id !== s.ownerId || !board.data)
    throw Error("Tracker unavailable")
  const { snapshot, revision } = board.data
  const card = snapshot.items.find((c: { id: string }) => c.id === s.toolId)
  const rows = sharedRows(card) as Action[] | null
  if (
    !rows ||
    !card.sourceReview ||
    key([s.workspaceId, s.ownerId, card.sourceReview, "actions"].join("/")) !==
      s.canvasId
  )
    throw Error("Sharing disabled")
  if (
    !rows.every(
      (r) =>
        Number.isInteger(r?.rank) &&
        typeof r.project === "string" &&
        typeof r.action === "string",
    ) ||
    new Set(rows.map((r) => r.rank)).size !== rows.length
  )
    throw Error("Invalid actions")
  async function save() {
    card.trackerState = JSON.stringify(rows)
    if (
      card.trackerState.length > 120000 ||
      Buffer.byteLength(JSON.stringify(snapshot)) > maxBoardBytes
    )
      throw Error("Tracker too large")
    const write = await db
      .from("tinker_boards")
      .update({
        revision: revision + 1,
        snapshot,
        updated_at: new Date().toISOString(),
      })
      .match({ ...scope, revision })
      .select("revision")
      .maybeSingle()
    if (!write.data) throw Error("Tracker changed. Refresh first.")
    return revision + 1
  }
  return { rows, snapshot, revision, card, save }
}

async function github(token: string, repo: string) {
  const get = async (path: string) => {
    const res = await fetch("https://api.github.com/repos/" + repo + path, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
      },
    })
    if (!res.ok) throw Error("GitHub unavailable")
    return res.json()
  }
  const [meta, commits, pulls] = await Promise.all([
    get(""),
    get("/commits?per_page=100"),
    get("/pulls?state=open&per_page=100"),
  ])
  if (
    meta.full_name?.toLowerCase() !== repo.toLowerCase() ||
    !Array.isArray(pulls)
  )
    throw Error("Repository changed")
  return {activity:weekActivity(commits),line:githubLine(
    commits[0].sha,
    commits[0].commit.committer.date,
    meta.open_issues_count,
    pulls.length,
  )}
}
export async function syncTracker(
  db: SupabaseClient,
  s: Scope,
  mode: "enable" | "pause" | "refresh" | "cron",
) {
  const { rows, snapshot, revision, card, save } = await load(db, s)
  if (mode === "pause") {
    delete snapshot.automation
    return { revision: await save() }
  }
  if (mode !== "enable" && snapshot.automation?.tool !== s.toolId)
    throw Error("Enable sync first")
  if (
    mode === "cron" &&
    Date.now() - Date.parse(snapshot.automation.at) < 29 * 60000
  )
    return { revision }
  const brief = await db
    .from("project_briefs")
    .select("context")
    .match({ ...owner(s), id: card.sourceReview, state: "succeeded" })
    .single()
  const sources =
    weeklyRows(brief.data?.context ?? "")
      ?.filter((r) => r.source === "GitHub")
      .map((r) => r.name) ?? []
  const names = repoNames(sources, rows)
  if (!names.length) throw Error("No GitHub repositories in this review")
  const cfg = await resolveWorkspaceGithubRuntimeConfig(db, s)
  const results = await Promise.allSettled(
    names.map((n) => (cfg.token ? github(cfg.token, n) : Promise.reject())),
  )
  let ok = 0
  for (const [i, r] of results.entries()) {
    if (r.status === "fulfilled") ok++
    for (const row of rows.filter((row) => row.project === names[i])) {
      row.github = r.status === "fulfilled" ? r.value.line : "GitHub · Refresh failed"
      row.activity = r.status === "fulfilled" ? r.value.activity : undefined
    }
  }
  if (!ok && mode === "enable") throw Error("Check GitHub access in Settings")
  const digest = createHash("sha256").update(card.html).digest("hex")
  if (
    digest === "ee5e799f314ecde65ea8e4d900c59cec2e90eef5d5eec008863e81bf0b09360d" || digest === "11a1d7466f2beb6cd60be5a6297d601a231c6e221fdd50395f0ae54545644b41" || digest === "40c0dbc9ee29f6d92d0919a770d14dd316ee07de5b046ff384b22d97a1ac2d12" || digest ===
    "f92b47deae3ecb7f43ce8f7c163b663d4855f114af23ce58307ec222d27406ef"
  )
    card.html = actionDocument
  snapshot.automation = {
    tool: s.toolId,
    at: new Date().toISOString(),
    ok,
    total: names.length,
  }
  return { revision: await save(), ok, total: names.length }
}
export async function tickTrackers(db: SupabaseClient) {
  const workspace = process.env.DOCK_TINKER_WORKSPACE
  if (!workspace || process.env.DOCK_TINKER_QUEUE !== "1") return 0
  const { data, error } = await db
    .from("tinker_boards")
    .select("owner_id,conversation_id,snapshot->automation")
    .eq("workspace_id", workspace)
    .not("snapshot->automation", "is", null)
    .lt("snapshot->automation->>at",new Date(Date.now()-29*60000).toISOString())
    .order("updated_at")
    .limit(12)
  if (error) throw Error("Cannot load trackers")
  let synced = 0
  for (const b of data ?? []) {
    const link=b.automation as {tool:string;at:string}|null
    if (
      !link?.tool ||
      Date.now() - Date.parse(link.at) < 29 * 60000
    )
      continue
    try {
      await syncTracker(
        db,
        {
          workspaceId: workspace,
          ownerId: b.owner_id,
          canvasId: b.conversation_id,
          toolId: link.tool,
        },
        "cron",
      )
      synced++
    } catch {
      continue
    }
    if (synced >= 4) break
  }
  return synced
}
export async function writeProgress(
  db: SupabaseClient,
  s: Scope,
  input: Update,
  run: string,
) {
  const { rows, snapshot, revision, save } = await load(db, s)
  if (snapshot.automation?.tool !== s.toolId || input.revision !== revision)
    throw Error("Updates paused or revision changed")
  const i = rows.findIndex((r) => r.rank === input.rank)
  if (i < 0) throw Error("Action missing")
  const { next, decision } = propose(
    s,
    rows[i],
    input.note,
    input.requestStart,
    run,
  )
  rows[i] = next
  if (decision) {
    const { error } = await db.from("decisions").insert(decision)
    if (error) throw Error("Could not create Inbox decision")
  }
  try {
    return { revision: await save(), decisionId: decision?.id }
  } catch (error) {
    if (decision)
      await db
        .from("decisions")
        .update({ status: "expired" })
        .match({ ...owner(s), id: decision.id, status: "pending" })
    throw error
  }
}
export async function decideTracker(
  db: SupabaseClient,
  s: Scope,
  rank: number,
  id: string,
  hash: string,
  approve: boolean,
) {
  const { rows, snapshot, save } = await load(db, s)
  if (approve && snapshot.automation?.tool !== s.toolId)
    throw Error("Updates paused")
  const i = rows.findIndex((r) => r.rank === rank)
  if (i < 0) throw Error("Action missing")
  rows[i] = applyVerdict(s, rows[i], id, hash, approve)
  return save()
}
