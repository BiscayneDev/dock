import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import {
  startConnect,
  CONNECT_STATE_COOKIE,
  CONNECT_VERIFIER_COOKIE,
  CONNECT_CLIENT_COOKIE,
} from "@/lib/paybox-connect"
import { appendQueryFlag, sanitizeReturnTo } from "@/lib/oauth-pkce"

export const dynamic = "force-dynamic"

export const PAYBOX_RETURN_COOKIE = "dock_paybox_return"

/**
 * Start the in-app Connect Paybox flow: dynamically registers an OAuth client
 * with this deployment's callback URI (`https://api.paybox.sh/oauth/register`),
 * then redirects the browser to PayBox for passkey approval.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), "/settings")
  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.redirect(`${url.origin}/login?next=${encodeURIComponent(returnTo)}`)
  }

  try {
    const start = await startConnect(url.origin)
    const res = NextResponse.redirect(start.authorizeUrl, { headers: { "Cache-Control": "no-store" } })
    const cookieOptions = {
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "lax" as const,
      maxAge: 600,
      path: "/",
    }
    res.cookies.set(CONNECT_STATE_COOKIE, start.state, cookieOptions)
    res.cookies.set(CONNECT_VERIFIER_COOKIE, start.verifier, cookieOptions)
    res.cookies.set(CONNECT_CLIENT_COOKIE, start.clientId, cookieOptions)
    res.cookies.set(PAYBOX_RETURN_COOKIE, returnTo, cookieOptions)
    return res
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start Paybox connect"
    return NextResponse.redirect(
      `${url.origin}${appendQueryFlag(returnTo, "paybox", "error", message)}`,
    )
  }
}
