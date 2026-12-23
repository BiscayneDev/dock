import { NextResponse } from "next/server"
import { buildKnowledgeGraph, searchKnowledgeGraph } from "@/lib/knowledge-graph"
import { supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { requireKnowledgeOwner } from "../_auth"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const auth = await requireKnowledgeOwner(request)
  if (!auth.ok) return auth.response
  try {
    const docs = await supabaseKnowledgeRepo(auth.ctx.client).listDocs(auth.ctx.workspaceId, {
      type: "domain", status: "active", limit: 500,
    })
    const graph = buildKnowledgeGraph(docs)
    const q = new URL(request.url).searchParams.get("q")?.trim().slice(0, 256)
    const matches = q ? searchKnowledgeGraph(graph, q).map(hit => hit.docId) : undefined
    return NextResponse.json({ ...graph, matches }, { headers: { "Cache-Control": "private, no-store" } })
  } catch {
    return NextResponse.json({ error: "Could not load the knowledge graph." }, { status: 500 })
  }
}
