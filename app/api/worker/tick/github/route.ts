import { NextResponse } from "next/server"
import { authorized } from "@/lib/cron-auth"
import { githubIndex } from "@/lib/github-index-server"
import { adminClient } from "@/lib/tenancy"

export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(request: Request) {
  if (authorized(request) !== true) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const admin = adminClient()
  const {tickTrackers}=await import("@/lib/tinker/automation")
  const trackers=await tickTrackers(admin).catch(()=>{console.error("Tracker sync failed");return null})
  const deadline = Date.now() + 180_000
  let batches = 0
  while (Date.now() < deadline && batches < 20) {
    const { data, error } = await admin.from("github_knowledge_sync")
      .select("workspace_id, owner_id").eq("done", false).lte("available_at", new Date().toISOString())
      .order("available_at").limit(1).maybeSingle()
    if (error) return NextResponse.json({ ok: false }, { status: 500 })
    if (!data) break
    const result = await githubIndex(admin, { workspaceId: data.workspace_id, ownerId: data.owner_id }, "continue")
    // A workspace transfer invalidates the previous owner's pending consent.
    if ("forbidden" in result) {
      const removed = await admin.from("github_knowledge_sync").delete()
        .eq("workspace_id", data.workspace_id).eq("owner_id", data.owner_id)
      if (removed.error) return NextResponse.json({ ok: false }, { status: 500 })
    }
    batches++
  }
  return NextResponse.json({ ok: true, batches, trackers })
}
