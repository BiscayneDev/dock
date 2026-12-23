import { adminClient } from "../../../../lib/tenancy"
import { authenticateConnectorToken, parseConnectorToken } from "../../../../lib/connector-rules"
import { inboxProposal, readInboxBrief } from "../../../../lib/inbox-brief"

const reject = (status: number) => Response.json({ error: "Proposal unavailable" }, { status })

export async function POST(request: Request) {
  const key = process.env.FIXTURE_STAGE_KEY
  if (process.env.NODE_ENV !== "test" || process.env.DINGHY_FIXTURE_WATCH !== "1" || !key) return reject(404)
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1]
  const parsed = parseConnectorToken(token)
  if (!parsed) return reject(401)
  try {
    const event = readInboxBrief(await request.text(), request.headers, key, Math.floor(Date.now() / 1000))
    if (!event) return reject(401)
    const db = adminClient()
    const connection = await db.from("dock_connections")
      .select("id, workspace_id, owner_id, link_ref, token_salt, token_hash, revoked_at")
      .eq("id", parsed.connectionId).maybeSingle()
    if (connection.error || !connection.data) return reject(401)
    const auth = authenticateConnectorToken(token, connection.data)
    if (!auth.ok || auth.linkRef !== event.link || auth.workspaceId !== event.workspace) return reject(403)
    const roster = await db.from("agents").select("runtime_agent, display_name, kind").eq("workspace_id", auth.workspaceId)
    if (roster.error) return reject(503)
    const proposal = inboxProposal(roster.data.map(a => ({
      key: a.runtime_agent, displayName: a.display_name, isChief: a.kind === "chief_of_staff",
    })))
    if (!proposal) return reject(409)
    const { data, error } = await db.rpc("stage_inbox_brief_v1", {
      p_connection: auth.connectionId, p_owner: auth.ownerId, p_hash: connection.data.token_hash,
      p_event: event, p_proposal: proposal,
    })
    if (error || !data) return reject(error?.code === "42501" ? 403 : 409)
    return Response.json(data, { status: data.replayed ? 200 : 201 })
  } catch {
    return reject(503)
  }
}
