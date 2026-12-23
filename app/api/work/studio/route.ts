import { assistantContext } from "@/lib/assistant-store"
import { weeklyMarker } from "@/lib/weekly-review"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return Response.json({ error: "Sign in to Dock." }, { status: 401 })
  const { workspaceId, userId, supabase } = ctx
  const [builds, reviews] = await Promise.all([
    supabase
      .from("messages")
      .select(
        "meta,conversation_id,conversations!inner(workspace_id,owner_id,title)",
      )
      .eq("conversations.workspace_id", workspaceId)
      .eq("conversations.owner_id", userId)
      .eq("meta->>kind", "tinker")
      .not("meta->>experiment", "is", null)
      .order("created_at", { ascending: false })
      .limit(24),
    supabase
      .from("project_briefs")
      .select("id,goal,state")
      .eq("workspace_id", workspaceId)
      .eq("owner_id", userId)
      .like("context", weeklyMarker + "%")
      .order("created_at", { ascending: false })
      .limit(1),
  ])
  const seen = new Set<string>()
  const recent = []
  for (const row of builds.data ?? []) {
    const build = row.meta?.experiment
    if (
      typeof build !== "string" ||
      !/^[a-f0-9-]{36}$/.test(build) ||
      seen.has(row.conversation_id)
    )
      continue
    seen.add(row.conversation_id)
    const chat = Array.isArray(row.conversations)
      ? row.conversations[0]
      : row.conversations
    recent.push({ build, title: chat?.title || "Untitled canvas" })
    if (recent.length === 3) break
  }
  return Response.json(
    {
      workspaceId,
      recent,
      review: reviews.data?.[0],
      historyUnavailable: !!(builds.error || reviews.error),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  )
}
