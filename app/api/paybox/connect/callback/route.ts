import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  completeConnect,
  CONNECT_STATE_COOKIE,
  CONNECT_VERIFIER_COOKIE,
  CONNECT_CLIENT_COOKIE,
} from "@/lib/paybox-connect"
import { saveConnectedOauth } from "@/lib/paybox"
import {
  listPayboxCredentialsForToken,
  saveWorkspacePayboxConnection,
} from "@/lib/paybox-workspace-server"
import { appendQueryFlag, sanitizeReturnTo } from "@/lib/oauth-pkce"
import { PAYBOX_RETURN_COOKIE } from "../route"

export const dynamic = "force-dynamic"

function readCookie(request: Request, name: string): string | undefined {
  const raw = request.headers.get("cookie")
  if (!raw) return undefined
  for (const part of raw.split(";")) {
    const trimmed = part.trim()
    if (trimmed.startsWith(`${name}=`)) {
      return decodeURIComponent(trimmed.slice(name.length + 1))
    }
  }
  return undefined
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const returnTo = sanitizeReturnTo(readCookie(request, PAYBOX_RETURN_COOKIE), "/settings")

  const back = (status: string, reason?: string): NextResponse => {
    const dest = appendQueryFlag(returnTo, "paybox", status, reason)
    const res = NextResponse.redirect(`${url.origin}${dest}`, { headers: { "Cache-Control": "no-store" } })
    for (const name of [
      CONNECT_STATE_COOKIE,
      CONNECT_VERIFIER_COOKIE,
      CONNECT_CLIENT_COOKIE,
      PAYBOX_RETURN_COOKIE,
    ]) {
      res.cookies.set(name, "", { httpOnly: true, maxAge: 0, path: "/" })
    }
    return res
  }

  const ctx = await assistantContext()
  if (!ctx) return back("error", "sign_in")

  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  const error = url.searchParams.get("error")

  if (error) {
    return back("error", error)
  }

  const cookieState = readCookie(request, CONNECT_STATE_COOKIE)
  const verifier = readCookie(request, CONNECT_VERIFIER_COOKIE)
  const clientId = readCookie(request, CONNECT_CLIENT_COOKIE)

  if (!code || !state || !cookieState || state !== cookieState) {
    return back("error", "connect session expired — try again")
  }
  if (!verifier || !clientId) {
    return back("error", "missing connect cookies — try again")
  }

  try {
    const oauth = await completeConnect(url.origin, code, verifier, clientId)

    // Best-effort: inspect granted wallet credentials right away so wallet_address is saved
    let walletCredentialId: string | null = null
    let walletAddress: string | null = null
    const creds = await listPayboxCredentialsForToken(oauth.accessToken)
    const primary = creds.find((c) => Boolean(c.address)) ?? creds[0]
    if (primary) {
      walletCredentialId = primary.id || null
      walletAddress = primary.address ?? null
    }

    await saveWorkspacePayboxConnection(adminClient(), {
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      oauth,
      walletCredentialId,
      walletAddress,
    })

    if (ctx.isOwner) {
      await saveConnectedOauth(oauth).catch(() => null)
    }

    return back("connected")
  } catch (err) {
    const message = err instanceof Error ? err.message : "token exchange failed"
    return back("error", message)
  }
}
