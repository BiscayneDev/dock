import { NextResponse } from "next/server"
import { payboxOwner } from "@/lib/paybox-owner"
import { startConnect, CONNECT_STATE_COOKIE } from "@/lib/paybox-connect"
import { deriveIntegrationSealKey, sealWorkspaceSecret, sanitizeReturnTo } from "@/lib/oauth-pkce"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const url = new URL(request.url)
  const ctx = await payboxOwner()
  if (!ctx) return NextResponse.json({ error: "Workspace owner required" }, { status: 403 })
  try {
    const key = deriveIntegrationSealKey("pkce-cookie")
    const { authorizeUrl, state, verifier, clientId } = await startConnect(url.origin)
    const binding = JSON.stringify([ctx.workspaceId, ctx.userId, url.origin])
    const cookie = sealWorkspaceSecret("pkcev1", JSON.stringify({
      state, verifier, clientId, expiresAt: Date.now() + 600_000,
      returnTo: sanitizeReturnTo(url.searchParams.get("returnTo"), "/settings"),
    }), key, binding)
    const res = NextResponse.redirect(authorizeUrl, { headers: { "Cache-Control": "no-store" } })
    res.cookies.set(CONNECT_STATE_COOKIE, cookie, {
      httpOnly: true, secure: url.protocol === "https:", sameSite: "lax", maxAge: 600, path: "/api/paybox",
    })
    return res
  } catch {
    return NextResponse.json({ error: "Could not start PayBox connection" }, { status: 503 })
  }
}
