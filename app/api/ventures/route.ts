import { NextResponse } from "next/server"
import {
  currentUser,
  ensureWorkspace,
  resolveUserWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import { isUuid } from "@/lib/assistant-store"
import { isInstanceOwnerEmail } from "@/lib/owner-gate"
import { listWorkspaceVentures } from "@/lib/venture-playbook-server"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const supabase = await sessionClient()
    const user = await currentUser(supabase)
    if (!user) {
      return NextResponse.json({ error: "Not signed in" }, { status: 401 })
    }

    const ws = await ensureWorkspace(supabase, user)
    const resolved = await resolveUserWorkspace(supabase, user.id).catch(() => null)
    const isOwner =
      isInstanceOwnerEmail(user.email ?? null, process.env.DOCK_OWNER_EMAIL) ||
      resolved?.role === "owner"

    const rawVenture = new URL(request.url).searchParams.get("venture")?.trim() ?? ""
    const activeVentureId = rawVenture && isUuid(rawVenture) ? rawVenture : null

    const { ventures, activeVenture } = await listWorkspaceVentures(supabase, ws.id, {
      activeVentureId,
      isOwner,
    })

    return NextResponse.json(
      {
        workspaceId: ws.id,
        ventures,
        activeVenture,
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load ventures"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
