import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { ConnectorAuth } from "../connector-rules.ts"
import { codingAgent } from "./delegate.ts"

type Auth = Extract<ConnectorAuth, {ok:true}>
type Flags = { DOCK_TINKER_QUEUE?: string; DOCK_TINKER_WORKSPACE?: string }

const fail = (status: number) => ({status, body:{error:"Draft unavailable"}})

export function dinghyDraftInput(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const body = value as Record<string, unknown>
  if (Object.keys(body).length !== 2 || !Object.hasOwn(body,"message") || !Object.hasOwn(body,"client_message_id") ||
      typeof body.message !== "string" || body.message.includes("\0") || body.message.length > 1400 || body.message.trim().length < 5 ||
      typeof body.client_message_id !== "string" || !/^[a-f0-9]{32,64}$/.test(body.client_message_id)) return null
  return {message:body.message, clientMessageId:body.client_message_id}
}

// A domain-separated identifier, bound to the authenticated connection AND its owner/workspace.
// This is an idempotency key, never an authorization token.
export function dinghyDraftId(auth: Auth, clientMessageId: string) {
  const hex = createHash("sha256").update(JSON.stringify([
    "tinker:dinghy-draft:v1", auth.workspaceId, auth.ownerId, auth.connectionId, clientMessageId,
  ])).digest("hex")
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-8"+hex.slice(13,16)+"-a"+hex.slice(17,20)+"-"+hex.slice(20,32)
}

/** Stage a private review draft, not an executable run. Never writes workspace messages. */
export async function stageDinghyDraft(db: SupabaseClient, auth: Auth, body: unknown, flags: Flags) {
  const input = dinghyDraftInput(body)
  if (!input) return fail(400)
  if (flags.DOCK_TINKER_QUEUE !== "1" || flags.DOCK_TINKER_WORKSPACE !== auth.workspaceId) return fail(403)
  const isAuthorized = async () => {
    const workspace = await db.from("workspaces").select("owner_id").eq("id",auth.workspaceId).maybeSingle()
    if (workspace.error) throw Error("owner lookup")
    if (workspace.data?.owner_id !== auth.ownerId) return false
    const link = await db.from("dock_connections").select("id, workspace_id, owner_id, link_ref, revoked_at")
      .eq("id",auth.connectionId).maybeSingle()
    if (link.error) throw Error("connection lookup")
    return !!link.data && link.data.id === auth.connectionId && link.data.workspace_id === auth.workspaceId &&
      link.data.owner_id === auth.ownerId && link.data.link_ref === auth.linkRef && link.data.revoked_at === null
  }
  if (!await isAuthorized()) return fail(403)
  const agents = await db.from("agents").select("runtime_agent, display_name, kind").eq("workspace_id",auth.workspaceId)
  if (agents.error) return fail(503)
  const roster = (agents.data ?? []).map(a=>({key:a.runtime_agent,displayName:a.display_name,isChief:a.kind==="chief_of_staff"}))
  const chief = roster.find(a=>a.isChief)
  if (!chief || !/^[a-zA-Z0-9_-]{1,64}$/.test(chief.key) || !codingAgent(roster,chief)) return fail(409)

  const id = dinghyDraftId(auth,input.clientMessageId)
  const scoped = {id,workspace_id:auth.workspaceId,owner_id:auth.ownerId,project_id:null,title:"Dinghy draft",agent:chief.key,preview:""}
  const boardScope = {conversation_id:id,workspace_id:auth.workspaceId,owner_id:auth.ownerId}
  const success = (status: number) => ({status,body:{conversation_id:id,status:"draft"}})
  const replay = async () => {
    if (!await isAuthorized()) return fail(403)
    const thread = await db.from("conversations").select("workspace_id,owner_id,project_id,title,agent,preview").eq("id",id).maybeSingle()
    if (thread.error) return fail(503)
    const existing = thread.data
    if (!existing || existing.workspace_id !== scoped.workspace_id || existing.owner_id !== scoped.owner_id ||
        existing.project_id !== null || existing.title !== scoped.title || existing.agent !== scoped.agent || existing.preview !== "") return fail(409)
    const saved = await db.from("tinker_boards").select("revision,snapshot").match(boardScope).maybeSingle()
    if (saved.error) return fail(503)
    const snapshot = saved.data?.snapshot
    if (saved.data?.revision !== 1 || snapshot?.dinghyDraft?.prompt !== input.message ||
        !Array.isArray(snapshot.items) || snapshot.items.length || !Array.isArray(snapshot.lines) || snapshot.lines.length) return fail(409)
    if (!await isAuthorized()) return fail(403)
    return success(200)
  }

  // Never upsert. In the rare case of a partial create, an empty generic
  // conversation is harmless. Refuse retries if no matching board is present;
  // never add a board to an existing chat or recreate a consumed board. If
  // the entire thread is hard-deleted (cascading to its board), the database
  // has no tombstone and the deterministic ID can be staged again.
  if (!await isAuthorized()) return fail(403)
  const thread = await db.from("conversations").insert(scoped)
  if (thread.error?.code === "23505") return replay()
  if (thread.error) return fail(503)
  if (!await isAuthorized()) return fail(403)
  const saved = await db.from("tinker_boards").insert({...boardScope,revision:1,snapshot:{
    items:[], lines:[], dinghyDraft:{prompt:input.message},
  }})
  if (saved.error) return fail(saved.error.code==="23505"?409:503)
  if (!await isAuthorized()) return fail(403)
  return success(201)
}
