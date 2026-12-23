import { requireKnowledgeSession } from "../../_auth"
import { isUuid } from "@/lib/assistant-store"
import { ownsSourceIndex } from "@/lib/source-recall"

export async function GET(request: Request) {
  const auth = await requireKnowledgeSession()
  if (!auth.ok) return auth.response
  const { client, workspaceId, userId } = auth.ctx
  if (!(await ownsSourceIndex(client, workspaceId, userId))) return new Response(null, { status: 403 })
  const params = new URL(request.url).searchParams
  const id = params.get("id") ?? "",
    surface = params.get("surface") ?? ""
  if (!isUuid(id) || !["Chat", "Work", "Tinker"].includes(surface)) return new Response(null, { status: 400 })
  const result =
    surface === "Chat"
      ? await client
          .from("messages")
          .select("output:content,conversations!inner(workspace_id,owner_id)")
          .eq("conversations.workspace_id", workspaceId)
          .eq("conversations.owner_id", userId)
          .eq("id", id)
          .eq("role", "assistant")
          .eq("meta->trace->run->>status", "completed")
          .maybeSingle()
      : await client
          .from("task_runs")
          .select("output")
          .eq("workspace_id", workspaceId)
          .eq("owner_id", userId)
          .eq("id", id)
          .eq("status", "succeeded")
          .maybeSingle()
  if (result.error || !result.data?.output) return new Response(null, { status: 404 })
  return Response.json({ output: result.data.output }, { headers: { "Cache-Control": "private, no-store" } })
}
