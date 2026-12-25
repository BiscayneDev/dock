import { assistantContext } from "@/lib/assistant-store"
import { load } from "@/lib/artifact-store"
import { fence, nextId, parseEdit, revision } from "@/lib/artifact-thread"
import { reviseArtifact } from "@/lib/revise-artifact"

export const maxDuration = 120
type Params = { params: Promise<{ id: string }> }
function reply(status: number, body: unknown = null) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } })
}

export async function GET(req: Request, { params }: Params) {
  const ctx = await assistantContext()
  if (!ctx) return reply(401)
  const versions = new URL(req.url).searchParams.getAll("version")
  const [v] = versions
  if (versions.length > 1 || (v !== undefined && (!/^[1-9]\d*$/.test(v) || !Number.isSafeInteger(Number(v))))) return reply(400)
  const doc = await load(ctx, (await params).id, v === undefined ? undefined : Number(v))
  return doc
    ? reply(200, { ...doc.artifact, history: doc.history, landingBinding: doc.landingBinding })
    : reply(404)
}

export async function POST(req: Request, { params }: Params) {
  if (req.headers.get("origin") !== new URL(req.url).origin) return reply(403)
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    Number(req.headers.get("content-length")) > 16384
  )
    return reply(400)
  const ctx = await assistantContext()
  if (!ctx) return reply(401)
  const edit = parseEdit(await req.json().catch(() => null))
  if (!edit) return reply(400)
  const { id } = await params
  const doc = await load(ctx, id)
  if (!doc) return reply(404)
  if (edit.version !== doc.artifact.version) return reply(409)
  try {
    const html = await reviseArtifact(ctx, doc.artifact.html, edit.note, req.signal)
    if (html.includes("```")) return reply(422)
    const fresh = await load(ctx, id)
    if (
      !fresh ||
      fresh.conversation !== doc.conversation ||
      fresh.project !== doc.project ||
      fresh.artifact.version !== edit.version ||
      fresh.artifact.html !== doc.artifact.html
    )
      return reply(409)
    req.signal.throwIfAborted()
    const next = revision(doc.artifact, edit.note, html)
    const { error } = await ctx.supabase.from("messages").insert({
      id: nextId(doc.artifact),
      conversation_id: doc.conversation,
      role: "assistant",
      agent: doc.agent,
      content: fence(next),
      meta: {
        projectId: doc.project,
        artifactId: id,
        artifactTitle: next.title,
        artifactVersion: next.version,
        artifactNote: edit.note,
        ...(doc.landingBinding ? { landingBinding: doc.landingBinding } : {}),
      },
    })
    if (error) return reply(error.code === "23505" ? 409 : 500)
    return reply(200, {
      ...next,
      history: [{ version: next.version, note: edit.note }, ...doc.history].slice(0, 100),
      landingBinding: doc.landingBinding,
    })
  } catch {
    return reply(502)
  }
}
