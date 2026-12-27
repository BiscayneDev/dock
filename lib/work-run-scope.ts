import type { AssistantContext } from "@/lib/assistant-store"

// A stale owner membership alone cannot authorize a private run after ownership transfer.
// The scope is a consistency check between the page and the GET, never a credential.
export async function workRunScope(ctx: AssistantContext | null, id: string): Promise<string | null> {
  if (ctx?.role !== "owner" || !ctx.userId || !ctx.workspaceId) return null
  try {
    const { data, error } = await ctx.supabase.from("workspaces").select("id, owner_id")
      .eq("id", ctx.workspaceId).maybeSingle()
    if (error || data?.id !== ctx.workspaceId || data.owner_id !== ctx.userId) return null
    return [ctx.userId, ctx.workspaceId, ctx.role, id].join(":")
  } catch {
    return null
  }
}
