import { dashboardFor } from "@/lib/beacon-dashboard"
import { requireKnowledgeSession } from "../_auth"
import { adminClient } from "@/lib/tenancy"
import { ownsSourceIndex } from "@/lib/source-recall"
import { projectUsage } from "@/lib/beacon-server"

export const dynamic = "force-dynamic"

export async function GET() {
  const auth = await requireKnowledgeSession()
  if (!auth.ok) return auth.response
  const { workspaceId, userId } = auth.ctx
  const admin = adminClient()
  if (!(await ownsSourceIndex(admin, workspaceId, userId))) return new Response(null, { status: 403 })
  const [summary, shipyard] = await Promise.all([
    dashboardFor(admin, workspaceId, userId).catch(() => null),
    projectUsage(admin, workspaceId, userId).catch(() => null),
  ])
  if (!summary) return new Response(null, { status: 503 })
  return Response.json({ ...summary, shipyard }, { headers: { "Cache-Control": "private, no-store" } })
}
