import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import {
  buildBrokerStartUrl,
  deriveIntegrationSealKey,
  generatePkcePair,
  resolveDinghyBrokerOrigin,
  sanitizeReturnTo,
  sealWorkspaceSecret,
} from "@/lib/oauth-pkce"

export const dynamic = "force-dynamic"

export const GITHUB_PKCE_COOKIE = "dock_github_pkce"

export async function GET(request: Request) {
  const url = new URL(request.url)
  const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), "/settings")
  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.redirect(`${url.origin}/login?next=${encodeURIComponent(returnTo)}`)
  }

  const { verifier, challenge, state } = generatePkcePair()
  const cookieKey = deriveIntegrationSealKey("pkce-cookie")
  const sealedCookie = sealWorkspaceSecret(
    "pkcev1",
    JSON.stringify({
      v: 1,
      provider: "github",
      verifier,
      state,
      returnTo,
      exp: Date.now() + 10 * 60_000,
    }),
    cookieKey,
    ctx.workspaceId,
  )

  const authorizeUrl = buildBrokerStartUrl({
    brokerOrigin: resolveDinghyBrokerOrigin(),
    provider: "github",
    challenge,
    state,
    callbackOrigin: url.origin,
  })

  const res = NextResponse.redirect(authorizeUrl, { headers: { "Cache-Control": "no-store" } })
  res.cookies.set(GITHUB_PKCE_COOKIE, sealedCookie, {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  })
  return res
}
