import { NextResponse } from "next/server"
import { buildKnowledgeGraph, searchKnowledgeGraph } from "@/lib/knowledge-graph"
import { supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { requireKnowledgeSession } from "../_auth"
import { adminClient } from "@/lib/tenancy"
import { ownsSourceIndex, loadSourceRepos } from "@/lib/source-recall"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const auth = await requireKnowledgeSession()
  if (!auth.ok) return auth.response
  try {
    const admin = adminClient()
    const { workspaceId, userId, client } = auth.ctx
    if (!await ownsSourceIndex(admin, workspaceId, userId)) {
      return NextResponse.json({ error: "Workspace owner access required." }, { status: 403 })
    }
    const [docs, indexed] = await Promise.all([
      supabaseKnowledgeRepo(client).listDocs(workspaceId, { type: "domain", status: "active", limit: 500 }),
      loadSourceRepos(admin, workspaceId),
    ])
    const graph = buildKnowledgeGraph(docs, indexed)
    const q = new URL(request.url).searchParams.get("q")?.trim().slice(0, 256)
    const matches = q ? searchKnowledgeGraph(graph, q).map(hit => hit.docId) : undefined
    return NextResponse.json({ ...graph, matches }, { headers: { "Cache-Control": "private, no-store" } })
  } catch {
    return NextResponse.json({ error: "Could not load the knowledge graph." }, { status: 500 })
  }
}
