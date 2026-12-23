import type { AssistantContext } from "./assistant-store"
import { projectWorkReview } from "./loft/work-review.ts"

const reply = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { "Cache-Control": "private, no-store" },
})

async function readBody(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) throw new Error()
  const bytes = new Uint8Array(4096)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > bytes.length) {
      await reader.cancel()
      throw new Error()
    }
    bytes.set(value, size)
    size += value.length
  }
  return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes.subarray(0, size)))
}

export async function handleLearning(request: Request, ctx: AssistantContext | null, run: string, source: "run" | "chat" = "run") {
  if (!ctx || ctx.role !== "owner") return reply(null, ctx ? 403 : 401)
  const { supabase, workspaceId, userId } = ctx
  const url = new URL(request.url)
  const scope = source === "chat"
    ? { p_workspace_id: workspaceId, p_message_id: run }
    : { p_workspace_id: workspaceId, p_run_id: run }
  const identity = { workspace_id: workspaceId, run_id: run, actor_id: userId }
  if (request.method === "GET") {
    const { data, error } = await supabase.rpc(source === "chat" ? "read_chat_learning" : "read_run_learning", scope)
    if (error) return reply(null, 503)
    if (!data) return reply(null, 404)
    if (!url.search) return reply(data)
    if (url.search !== "?view=loft") return reply(null, 400)
    if (!data.revision || data.stale !== false) return reply({ event: null })
    try {
      return reply({ event: projectWorkReview({
        ...identity, revision: data.revision, rating: data.rating, lesson: data.lesson,
        share: data.share, output_hash: data.rating === "withdraw" ? null : data.outputHash,
      }, workspaceId) })
    } catch {
      return reply(null, 422)
    }
  }

  if (request.headers.get("origin") !== url.origin) return reply(null, 403)
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return reply(null, 415)
  const body = await readBody(request).catch(() => null)
  if (!body || Object.keys(body).sort().join() !== "lesson,outputHash,rating,revision,share" ||
      !Number.isInteger(body.revision) || body.revision < 0) return reply(null, 400)
  const { revision, rating, lesson, share, outputHash } = body
  const hash = rating === "withdraw" ? null : outputHash
  try {
    projectWorkReview({ ...identity, revision: revision + 1, rating, lesson, share, output_hash: hash }, workspaceId)
  } catch {
    return reply(null, 422)
  }
  const { data, error } = await supabase.rpc(source === "chat" ? "review_chat_learning" : "review_run_learning", {
    ...scope, p_revision: revision, p_rating: rating, p_lesson: lesson, p_share: share, p_output_hash: hash,
  })
  if (error) {
    const status = { "42501": 403, "40001": 409, "22023": 422 }[error.code]
    return reply(null, status ?? 503)
  }
  return reply(data)
}
