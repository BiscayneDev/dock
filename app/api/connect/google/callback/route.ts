import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { connectWorkspaceGoogle } from "@/lib/google-connect-server"
import {
  appendQueryFlag,
  deriveIntegrationSealKey,
  resolveDinghyBrokerOrigin,
  sanitizeReturnTo,
  unsealWorkspaceSecret,
} from "@/lib/oauth-pkce"
import { GOOGLE_PKCE_COOKIE } from "../start/route"

export const dynamic = "force-dynamic"

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie")
  if (!raw) return null
  for (const part of raw.split(";")) {
    const trimmed = part.trim()
    if (trimmed.startsWith(`${name}=`)) {
      return decodeURIComponent(trimmed.slice(name.length + 1))
    }
  }
  return null
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const ctx = await assistantContext()

  const finish = (dest: string) => {
    const res = NextResponse.redirect(`${url.origin}${dest}`, {
      headers: { "Cache-Control": "no-store" },
    })
    res.cookies.set(GOOGLE_PKCE_COOKIE, "", { httpOnly: true, maxAge: 0, path: "/" })
    return res
  }

  if (!ctx) {
    return finish("/login")
  }

  const rawCookie = readCookie(request, GOOGLE_PKCE_COOKIE)
  if (!rawCookie) {
    return finish(appendQueryFlag("/settings", "google", "error", "session_expired"))
  }

  let pkce: {
    provider: string
    verifier: string
    state: string
    returnTo: string
    exp: number
  }
  try {
    const key32 = deriveIntegrationSealKey("pkce-cookie")
    pkce = JSON.parse(unsealWorkspaceSecret("pkcev1", rawCookie, key32, ctx.workspaceId))
  } catch {
    return finish(appendQueryFlag("/settings", "google", "error", "invalid_session"))
  }

  const returnTo = sanitizeReturnTo(pkce.returnTo, "/settings")
  if (pkce.provider !== "google" || pkce.exp <= Date.now()) {
    return finish(appendQueryFlag(returnTo, "google", "error", "session_expired"))
  }

  const state = url.searchParams.get("state") ?? ""
  if (!state || state !== pkce.state) {
    return finish(appendQueryFlag(returnTo, "google", "error", "state_mismatch"))
  }

  const oauthErr = url.searchParams.get("error")
  const ticket = url.searchParams.get("ticket") ?? ""
  if (oauthErr || !ticket) {
    return finish(appendQueryFlag(returnTo, "google", "error", oauthErr || "missing_ticket"))
  }

  try {
    const brokerOrigin = resolveDinghyBrokerOrigin()
    const redeemRes = await fetch(`${brokerOrigin}/api/oauth/dock/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ticket, code_verifier: pkce.verifier }),
      signal: AbortSignal.timeout(12_000),
    })

    if (!redeemRes.ok) {
      return finish(appendQueryFlag(returnTo, "google", "error", "redeem_failed"))
    }

    const grant = (await redeemRes.json()) as {
      jti?: string
      provider?: string
      accessToken?: string
      refreshToken?: string | null
      refreshTicket?: string | null
      expiresAt?: string | null
      accountId?: string | null
      scopes?: string[]
    }

    if (grant.provider !== "google" || !grant.accessToken) {
      return finish(appendQueryFlag(returnTo, "google", "error", "invalid_grant"))
    }

    const saved = await connectWorkspaceGoogle(adminClient(), {
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      googleEmail: grant.accountId || "connected@google",
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken ?? null,
      refreshTicket: grant.refreshTicket ?? null,
      expiresAt: grant.expiresAt ?? null,
      scopes: Array.isArray(grant.scopes) ? grant.scopes : [],
      grantJti: grant.jti ?? null,
    })

    if (!saved.ok) {
      return finish(appendQueryFlag(returnTo, "google", "error", saved.error))
    }

    return finish(appendQueryFlag(returnTo, "google", "connected"))
  } catch (err) {
    const reason = err instanceof Error ? err.message : "connect_failed"
    return finish(appendQueryFlag(returnTo, "google", "error", reason))
  }
}
