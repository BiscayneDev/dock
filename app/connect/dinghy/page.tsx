import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { DockEntry } from "@/components/DockEntry"
import { assistantContext } from "@/lib/assistant-store"
import { DEFAULT_CHIEF_NAME, adminClient, currentUser } from "@/lib/tenancy"
import { connectionStatus } from "@/lib/connector"
import { isValidDinghyOAuthState } from "@/lib/connector-url"
import { ConnectDinghyClient } from "./ConnectDinghyClient"

export const metadata: Metadata = {
  title: "Connect Dinghy — Dock",
  robots: { index: false, follow: false },
}

export const dynamic = "force-dynamic"

export default async function ConnectDinghyPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>
}) {
  const sp = await searchParams
  const rawState = typeof sp.state === "string" ? sp.state.trim() : ""
  const validState = isValidDinghyOAuthState(rawState) ? rawState : null

  const ctx = await assistantContext()
  if (!ctx) {
    const nextPath = validState
      ? `/connect/dinghy?state=${encodeURIComponent(validState)}`
      : "/connect/dinghy"
    redirect(`/login?next=${encodeURIComponent(nextPath)}`)
  }

  const admin = adminClient()
  const [{ data: chiefRow }, status, user] = await Promise.all([
    admin
      .from("agents")
      .select("display_name")
      .eq("workspace_id", ctx.workspaceId)
      .eq("kind", "chief_of_staff")
      .maybeSingle(),
    connectionStatus(ctx.supabase, ctx.workspaceId).catch(() => ({ connected: false })),
    currentUser(ctx.supabase).catch(() => null),
  ])

  const chiefName = (
    (chiefRow as { display_name?: string } | null)?.display_name ?? DEFAULT_CHIEF_NAME
  ).slice(0, 40)

  return (
    <DockEntry>
      <ConnectDinghyClient
        chiefName={chiefName}
        userEmail={user?.email ?? null}
        alreadyConnected={Boolean(status.connected)}
        state={validState}
      />
    </DockEntry>
  )
}
