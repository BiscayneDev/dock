import { NextResponse, type NextRequest } from "next/server"
import { payboxOwner } from "@/lib/paybox-owner"
import { adminClient } from "@/lib/tenancy"
import { completeConnect, CONNECT_STATE_COOKIE } from "@/lib/paybox-connect"
import { listPayboxCredentialsForToken, saveWorkspacePayboxConnection } from "@/lib/paybox-workspace-server"
import { appendQueryFlag, deriveIntegrationSealKey, sanitizeReturnTo, unsealWorkspaceSecret } from "@/lib/oauth-pkce"
import { revokePayboxBudget } from "@/lib/paybox-budget"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  let returnTo = "/settings"
  function back(status: "connected" | "error") {
    const res = NextResponse.redirect(url.origin + appendQueryFlag(returnTo, "paybox", status), {
      headers: { "Cache-Control": "no-store" },
    })
    res.cookies.set(CONNECT_STATE_COOKIE, "", { maxAge: 0, path: "/api/paybox", httpOnly: true })
    return res
  }
  try {
    const ctx = await payboxOwner()
    const cookie = request.cookies.get(CONNECT_STATE_COOKIE)?.value
    const code = url.searchParams.get("code")
    if (!ctx || !cookie || !code || url.searchParams.has("error")) return back("error")
    const binding = JSON.stringify([ctx.workspaceId, ctx.userId, url.origin])
    const session = JSON.parse(unsealWorkspaceSecret("pkcev1", cookie, deriveIntegrationSealKey("pkce-cookie"), binding))
    if (!session.state || session.state !== url.searchParams.get("state") ||
        !session.clientId || !session.verifier || !(session.expiresAt > Date.now())) return back("error")
    returnTo = sanitizeReturnTo(session.returnTo, "/settings")
    const oauth = await completeConnect(url.origin, code, session.verifier, session.clientId)
    const network = process.env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet"
    const wallets = await listPayboxCredentialsForToken(oauth.accessToken, undefined, network)
    const primary = wallets.find(c => c.approvalMode === "autonomous") ?? wallets[0]
    if (!primary) return back("error")
    await revokePayboxBudget(ctx.supabase, ctx)
    const saved = await saveWorkspacePayboxConnection(adminClient(), {
      workspaceId: ctx.workspaceId, ownerId: ctx.userId, network, oauth,
      walletCredentialId: primary.id, walletAddress: primary.address,
    })
    return back(saved.ok ? "connected" : "error")
  } catch {
    return back("error")
  }
}
