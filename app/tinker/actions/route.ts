import { key } from "@/lib/tinker/stable-id"
import { publisherContext } from "@/lib/tinker/access"
import { adminClient } from "@/lib/tenancy"
import { getBrief } from "@/lib/briefs-store"
import { weeklyRows } from "@/lib/weekly-review"
import { loadBriefSyntheses } from "@/lib/swarm-synthesis-server"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import { actionDocument, actionRows } from "@/lib/tinker/actions"
import { isUuid } from "@/lib/mcp-protocol"

const fail = (error: string, status = 503) =>
  Response.json({ error }, { status })
export async function POST(req: Request) {
  if (
    req.headers.get("x-tinker") !== "1" ||
    req.headers.get("origin") !== new URL(req.url).origin
  )
    return fail("Forbidden", 403)
  const ctx = await publisherContext()
  if (!ctx) return fail("Tinker unavailable", 403)
  const review = (await req.json().catch(() => null))?.review
  if (!isUuid(review)) return fail("Invalid review", 400)
  const brief = await getBrief(ctx.supabase, review)
  if (
    !brief ||
    brief.ownerId !== ctx.userId ||
    brief.workspaceId !== ctx.workspaceId ||
    !weeklyRows(brief.context) ||
    brief.state !== "succeeded"
  )
    return fail("Completed review required", 404)
  const scope = { workspace_id: ctx.workspaceId, owner_id: ctx.userId }
  const admin = adminClient()
  const id = key([ctx.workspaceId, ctx.userId, brief.id, "actions"].join("/"))
  const build = key(id + "/card")
  const title = "Weekly actions · " + brief.createdAt.slice(0, 10)
  const board = await admin
    .from("tinker_boards")
    .select("snapshot")
    .match({ ...scope, conversation_id: id })
    .maybeSingle()
  if (board.error) return fail("Could not open saved canvases.")
  if (!board.data) {
    const runs = await ctx.supabase
      .from("task_runs")
      .select("id")
      .match(scope)
      .eq("payload->>briefId", brief.id)
    if (runs.error || !runs.data?.length)
      return fail("No review runs available.")
    const result = (
      await loadBriefSyntheses(
        admin,
        new Map([[brief.id, runs.data.map((r) => r.id)]]),
        new Map(),
      )
    ).get(brief.id)
    if (!result?.bullets.length || result.synthesizedBy === "deterministic")
      return fail("Waiting for Chief’s ranking.", 409)
    const conversation = await ctx.supabase
      .from("conversations")
      .insert({ ...scope, id, title, agent: CHIEF_RUNTIME_KEY })
    if (conversation.error && conversation.error.code !== "23505")
      return fail("Could not create the tracker conversation.")
    const owned = await ctx.supabase
      .from("conversations")
      .select("id")
      .match({ ...scope, id })
      .maybeSingle()
    if (!owned.data) return fail("Conversation unavailable.")
    const item = {
      id: build,
      name: title,
      version: 1,
      kind: "html",
      left: 60,
      top: 70,
      angle: 0,
      w: 810,
      html: actionDocument,
      trackerState: JSON.stringify(actionRows(result.bullets)),
      crewRead: true,
      sourceReview: brief.id,
    }
    const saved = await admin
      .from("tinker_boards")
      .insert({
        ...scope,
        conversation_id: id,
        revision: 1,
        snapshot: { items: [item], lines: [] },
      })
    if (saved.error && saved.error.code !== "23505")
      return fail("Could not save the tracker.")
  } else if (
    !board.data.snapshot.items.some((c: { id: string }) => c.id === build)
  )
    return fail("This tracker was removed from its canvas.", 409)
  const msg = await ctx.supabase
    .from("messages")
    .insert({
      id: key(id + "/link"),
      conversation_id: id,
      role: "assistant",
      agent: CHIEF_RUNTIME_KEY,
      content:
        "Weekly actions from your ranked review. Open an action to edit it. Enable GitHub sync to let your crew add notes and propose status changes in Inbox.",
      meta: { kind: "tinker", experiment: build },
    })
  if (msg.error && msg.error.code !== "23505")
    return fail(
      "Tracker saved but could not link the conversation. Retry to reconnect.",
    )
  return Response.json({ id, build })
}
