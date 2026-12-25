import { isUuid, type AssistantContext } from "@/lib/assistant-store"
import { delivery, type Delivery } from "@/lib/artifact-thread"
import { validateLandingBinding, type LandingBinding } from "@/lib/landing-sync"

// A saved version is bound to its original project. Check the current scope only,
// so a conversation moved by an older client can still be moved back.
export async function hasBoundArtifact(ctx: AssistantContext, conversation: string, project: string | null) {
  const query = ctx.supabase
    .from("messages")
    .select("id,conversations!inner(id)")
    .eq("conversations.workspace_id", ctx.workspaceId)
    .eq("conversation_id", conversation)
    .eq("role", "assistant")
    .not("meta->>artifactId", "is", null)
    .limit(1)
  const { data, error } = await (project ? query.eq("meta->>projectId", project) : query.is("meta->>projectId", null))
  if (error) throw error
  return data.length > 0
}

// Select scalar fields only. Never ship traces or preview source in the list.
export async function recent(ctx: AssistantContext) {
  const { data, error } = await ctx.supabase
    .from("messages")
    .select(
      "artifact:meta->>artifactId,title:meta->>artifactTitle,version:meta->artifactVersion,project:meta->>projectId,conversations!inner(project_id)",
    )
    .eq("conversations.owner_id", ctx.userId)
    .eq("conversations.workspace_id", ctx.workspaceId)
    .eq("role", "assistant")
    .not("meta->>artifactId", "is", null)
    .order("created_at", { ascending: false })
    .limit(32)
  if (error) throw error
  const items = new Map<string, Pick<Delivery, "id" | "title" | "version">>()
  for (const row of data) {
    if (row.project !== (row.conversations as unknown as { project_id: string | null }).project_id) continue
    const id = String(row.artifact)
    if (!isUuid(id) || typeof row.title !== "string" || !Number.isSafeInteger(row.version)) continue
    if ((items.get(id)?.version ?? 0) < Number(row.version))
      items.set(id, { id, title: row.title.slice(0, 80), version: Number(row.version) })
  }
  return Array.from(items.values()).slice(0, 5)
}

export async function load(ctx: AssistantContext, id: string, version?: number) {
  if (!isUuid(id)) return null
  const { data, error } = await ctx.supabase
    .from("messages")
    .select(
      "id,conversation_id,agent,title:meta->>artifactTitle,version:meta->artifactVersion,project:meta->>projectId,note:meta->>artifactNote,binding:meta->landingBinding,conversations!inner(id)",
    )
    .eq("conversations.owner_id", ctx.userId)
    .eq("conversations.workspace_id", ctx.workspaceId)
    .eq("role", "assistant")
    .eq("meta->>artifactId", id)
    .order("created_at", { ascending: false })
    .limit(100)
  if (error) throw error
  const latest = data[0]
  if (!latest) return null
  const conversation = latest.conversation_id
  const row = version === undefined ? latest : data.find((r) => r.version === version)
  if (!row || typeof row.title !== "string" || !Number.isSafeInteger(row.version)) return null
  const { data: message, error: readError } = await ctx.supabase
    .from("messages")
    .select("content,conversations!inner(project_id)")
    .eq("id", row.id)
    .eq("conversation_id", conversation)
    .eq("role", "assistant")
    .eq("meta->>artifactId", id)
    .eq("conversations.owner_id", ctx.userId)
    .eq("conversations.workspace_id", ctx.workspaceId)
    .maybeSingle()
  if (readError) throw readError
  if (!message) return null
  const project = (message.conversations as unknown as { project_id: string | null }).project_id
  if (row.project !== project) return null
  const source = delivery(message.content, [])
  if (!source) return null
  const scoped = data.filter((n) => n.conversation_id === conversation && n.project === project)
  let landingBinding: LandingBinding | null = null
  for (const n of scoped) {
    const checked = validateLandingBinding(n.binding)
    if (checked.ok) {
      landingBinding = checked.value
      break
    }
  }
  const history = scoped.map((n) => ({
    version: Number(n.version),
    note: String(n.note ?? "").slice(0, 2000),
  }))
  return {
    conversation,
    project,
    agent: row.agent,
    history,
    landingBinding,
    artifact: {
      id,
      title: row.title,
      html: source.html,
      version: Number(row.version),
      note: history.find((n) => n.version === row.version)?.note ?? "",
    },
  }
}
