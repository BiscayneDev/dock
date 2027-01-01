import { randomBytes, randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient, hashToken } from "@/lib/tenancy"
import { isUuid } from "@/lib/mcp-protocol"
import { readRevision } from "@/lib/tinker/runs"

const digest = /^[a-f0-9]{64}$/
const lifetime = 7 * 24 * 60 * 60 * 1000
const table = "tinker_shares"
// The bearer is valid only on the origin that minted it. Staging and
// production deployments can share a database but cannot exchange links.
function validOrigin(origin: string) {
  try {
    const url = new URL(origin)
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === origin
  } catch { return false }
}

function tokenDigest(token: string, origin: string) {
  return hashToken(JSON.stringify(["tinker-share:v1", origin, token]))
}

const fields = "share_id,expires_at,html_hash,card_id"
type Target = { workspace_id: string; owner_id: string; conversation_id: string; run_id: string }
type Card = { kind: string; id: string; runId?: string; html?: string }

// The board is a membership check only. Never serialize it, its saved rows,
// private appState or a client-supplied document into the share.
async function source(db: SupabaseClient, target: Target, hash: string) {
  const { run_id, ...board } = target
  const { data, error } = await db.from("tinker_boards").select("snapshot").match(board).maybeSingle()
  if (error) throw Error("Board unavailable")
  if (!Array.isArray(data?.snapshot?.items)) return null
  const matches = data.snapshot.items.filter((item: Card) => item?.runId === run_id)
  const card = matches[0]
  if (matches.length !== 1 || card.kind !== "html" || typeof card.id !== "string" || !isUuid(card.id)) return null
  const actor = { workspaceId: board.workspace_id, ownerId: board.owner_id }
  const revision = await readRevision(db, actor, run_id).catch(() => null)
  if (!revision || revision.html !== card.html || hashToken(revision.html) !== hash) return null
  return { html: revision.html, cardId: card.id }
}

const json = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } })

export async function manageTinkerShare(workspaceId: string, ownerId: string, body: Record<string, unknown>, origin: string) {
  const { action, conversationId, runId, hash, confirm, shareId } = body
  const allowed = ["action", "conversationId", "scope", "runId", "hash"]
  if (action === "create") allowed.push("confirm", "shareId")
  if (action === "revoke") allowed.push("shareId")
  if (!validOrigin(origin) || (action !== "status" && action !== "create" && action !== "revoke") ||
      typeof conversationId !== "string" || !isUuid(conversationId) ||
      typeof runId !== "string" || !isUuid(runId) || typeof hash !== "string" || !digest.test(hash) ||
      (action === "create" && confirm !== true) ||
      ((shareId !== undefined || action === "revoke") && (typeof shareId !== "string" || !isUuid(shareId))) ||
      Object.keys(body).some(key => !allowed.includes(key))) return json({}, 400)

  const db = adminClient()
  const target = { workspace_id: workspaceId, owner_id: ownerId, conversation_id: conversationId, run_id: runId }
  // Removing access must work even if the original run can no longer be rendered.
  if (action === "revoke") {
    const result = await db.from(table).delete().match({ ...target, share_id: shareId, html_hash: hash })
      .select("share_id").maybeSingle()
    if (result.error || !result.data) return json({}, result.error ? 503 : 409)
    return json({ active: false })
  }
  const saved = await source(db, target, hash)
  if (!saved) return json({}, 409)
  const { data, error } = await db.from(table).select(fields).match(target).maybeSingle()
  if (error) return json({}, 503)
  const now = Date.now()
  const active = data && Date.parse(data.expires_at) > now
  if (active && (data.html_hash !== hash || data.card_id !== saved.cardId)) return json({}, 409)
  if (action === "status") return json(active ?
    { active: true, shareId: data.share_id, expiresAt: new Date(data.expires_at).toISOString() } : { active: false })

  // An old confirmation must never replace a newer link. Initial creation races
  // hit the unique constraint; rotation and reuse of expired slots use CAS.
  if (shareId !== (active ? data.share_id : undefined)) return json({}, 409)
  const token = randomBytes(32).toString("hex")
  const row = {
    share_id: randomUUID(), token_hash: tokenDigest(token, origin), html_hash: hash, card_id: saved.cardId,
    created_at: new Date(now).toISOString(), expires_at: new Date(now + lifetime).toISOString(),
  }
  const write = data ? db.from(table).update(row).match({ ...target, share_id: data.share_id }) :
    db.from(table).insert({ ...target, ...row })
  const result = await write.select("share_id").maybeSingle()
  if (result.error || result.data?.share_id !== row.share_id)
    return json({}, result.error && result.error.code !== "23505" ? 503 : 409)
  return json({ active: true, shareId: row.share_id, expiresAt: row.expires_at, token })
}

// No viewer identity, run metadata, canvas state, or other workspace capabilities.
export async function readSharedTinker(token: string, origin: string): Promise<string | null> {
  const workspace = process.env.DOCK_TINKER_WORKSPACE
  if (!validOrigin(origin) || typeof token !== "string" || !digest.test(token) || process.env.DOCK_TINKER_QUEUE !== "1" || !workspace)
    return null
  try {
    const db = adminClient()
    const lookup = { token_hash: tokenDigest(token, origin), workspace_id: workspace }
    const { data, error } = await db.from(table).select("share_id,owner_id,conversation_id,run_id,html_hash,card_id")
      .match(lookup).gt("expires_at", new Date().toISOString()).maybeSingle()
    if (error || !data) return null
    const target = { workspace_id: workspace, owner_id: data.owner_id, conversation_id: data.conversation_id, run_id: data.run_id }
    const [owner, thread, saved] = await Promise.all([
      db.from("workspaces").select("id").match({ id: workspace, owner_id: data.owner_id }).maybeSingle(),
      db.from("conversations").select("id").match({ id: data.conversation_id, workspace_id: workspace, owner_id: data.owner_id }).maybeSingle(),
      source(db, target, data.html_hash),
    ])
    if (owner.error || !owner.data || thread.error || !thread.data || !saved || saved.cardId !== data.card_id) return null
    // A slow source check must not revive an expired, replaced or revoked link.
    const live = await db.from(table).select("share_id").match({ ...lookup, share_id: data.share_id })
      .gt("expires_at", new Date().toISOString()).maybeSingle()
    return !live.error && live.data ? saved.html : null
  } catch {
    return null
  }
}
