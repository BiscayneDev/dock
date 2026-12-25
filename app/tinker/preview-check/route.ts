import { createHash } from "node:crypto"
import { adminClient } from "@/lib/tenancy"
import { isUuid } from "@/lib/mcp-protocol"
import { tinkerAccess } from "@/lib/tinker/access"
import { documentFrom, readRef } from "@/lib/tinker/contract"

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex")
const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } })

export async function POST(request: Request) {
  const access = await tinkerAccess(request, true)
  if (access instanceof Response) return access
  const { ctx, body } = access
  const { runId, htmlHash, passed } = body
  if (typeof runId !== "string" || !isUuid(runId) || typeof passed !== "boolean" || typeof htmlHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(htmlHash) ||
      Object.keys(body).some(key => !["conversationId", "scope", "runId", "htmlHash", "passed"].includes(key))) {
    return reply(400)
  }

  // Authenticate the workspace owner and thread before using the service role.
  // Scope the read to the same run as readRevision. Do not accept browser HTML.
  const { data, error } = await ctx.supabase.from("task_runs")
    .select("payload,output").eq("id", runId).eq("workspace_id", ctx.workspaceId)
    .eq("owner_id", ctx.userId).eq("status", "succeeded").maybeSingle()
  if (error) return reply(503)
  if (!data || !readRef(data.payload) || typeof data.output !== "string") return reply(404)
  const html = documentFrom(data.output)
  if (!html || hash(html) !== htmlHash) return reply(409)

  // Browser checks the normalized document. Beacon joins the exact raw output
  // fingerprint, so replacing or deleting a revision invalidates its signal.
  const result = await adminClient().from("tinker_preview_checks").upsert({
    workspace_id: ctx.workspaceId, owner_id: ctx.userId, run_id: runId,
    output_hash: hash(data.output), passed, checked_at: new Date().toISOString(),
  }, { onConflict: "workspace_id,owner_id,run_id,output_hash" })
  return reply(result.error ? 503 : 204)
}
