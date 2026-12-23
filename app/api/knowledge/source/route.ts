import { requireKnowledgeSession } from "../_auth"
import { adminClient } from "@/lib/tenancy"
import { ownsSourceIndex, recallSource } from "@/lib/source-recall"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const auth = await requireKnowledgeSession()
  if (!auth.ok) return auth.response
  const { workspaceId, userId } = auth.ctx
  const admin = adminClient()
  if (!await ownsSourceIndex(admin, workspaceId, userId)) return new Response(null,{status:403})
  const q = new URL(request.url).searchParams.get("q")?.trim().slice(0,120)
  const [targets, index, hits] = await Promise.all([
    admin.from("beacon_targets").select("status,checked_at").eq("workspace_id",workspaceId).eq("owner_id",userId),
    admin.from("beacon_repos").select("repo,sha,indexed_at,files,parsed,skipped,errors,symbol_count,edge_count").eq("workspace_id",workspaceId).order("repo"),
    q && q.length >= 2 ? recallSource(admin, workspaceId, q) : undefined,
  ])
  if (targets.error || index.error) return new Response(null,{status:503})
  const states = targets.data
  return Response.json({
    repos:index.data, hits, total:states.length,
    failed:states.filter(t=>t.status==="failed").length,
    empty:states.filter(t=>t.status==="empty").length,
    pending:states.filter(t=>["pending","running"].includes(t.status)).length,
    checkedAt:states.map(t=>t.checked_at).filter(Boolean).sort().at(-1) ?? null,
  }, {headers:{"Cache-Control":"private, no-store"}})
}
