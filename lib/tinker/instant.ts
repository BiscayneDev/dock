import type { SupabaseClient } from "@supabase/supabase-js"
import { loadRoster } from "../briefs-store"
import { codingAgent } from "./delegate"
import { trackerDocument } from "./tracker"
import { checkedDocument } from "./validate"
import { requiredButtons } from "./contract"

// Builder can render standard business tools without inference. Recompute
// server-side on commit so no client-supplied HTML becomes a trusted revision.
export async function instantBuild(db: SupabaseClient, actor: {workspaceId:string; ownerId:string},
  prompt: unknown, commit: boolean) {
  if (typeof prompt !== "string" || prompt.length > 1400 || prompt.length < 5) throw Error("Invalid brief")
  const source = trackerDocument(prompt)
  if (!source) return { available: false }
  const html = checkedDocument(source)
  if (!html) throw Error("Invalid tracker")
  const requiredLabels = requiredButtons(prompt)
  if (!commit) return { available: true, html, requiredLabels }

  const roster = await loadRoster(db, actor.workspaceId)
  const lead = roster.find(agent => agent.isChief)
  const coder = lead && codingAgent(roster, lead)
  if (!lead || !coder) throw Error("Missing Builder")
  const now = new Date().toISOString()
  const {data,error} = await db.from("task_runs").insert({
    workspace_id: actor.workspaceId, owner_id: actor.ownerId, acting_as: actor.ownerId,
    agent_key: coder.key, actor_kind: "owner", target: "cloud", status: "succeeded",
    payload: {prompt, mode:"explore", tinker:{version:1, chief:lead.key, parentRunId:null}},
    started_at: now, finished_at: now, model:"dock/tracker-v1", spent_cents:0, budget_cents:0, output:html,
  }).select("id").single()
  if (error || !data) throw Error("Could not record tracker")
  return {available:true, runId:data.id, html, coder:coder.key, parentRunId:null, requiredLabels}
}
