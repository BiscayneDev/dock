import { assistantContext } from "./assistant-store.ts"
import { adminClient } from "./tenancy.ts"

// Instance administrators and workspace members cannot act for the wallet owner.
export async function payboxOwner() {
  const ctx = await assistantContext()
  if (ctx?.role !== "owner") return null
  const { data, error } = await adminClient().from("workspaces").select("id")
    .eq("id", ctx.workspaceId).eq("owner_id", ctx.userId).maybeSingle()
  return !error && data?.id === ctx.workspaceId ? ctx : null
}
