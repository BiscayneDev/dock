import { NextResponse, type NextRequest } from "next/server"
import { createServerClient } from "@supabase/ssr"
import { isBetaPathAllowed, isInstanceOwnerEmail } from "@/lib/owner-gate"
import { isDockMacUpdateAsset } from "@/lib/desktop-update-assets"

// Routes that stay open without a browser session:
// - sign-in itself
// - agent callbacks: OpenClaw agents curl these with no login (pre-existing, see docs)
// - PayBox OAuth callback: redirected here by PayBox
// - Worker tick: Vercel Cron, authenticated per-route with CRON_SECRET (fails closed, app/api/worker/tick)
// Agent callbacks (POST) are authenticated per-route with DOCK_AGENT_TOKEN (lib/agent-auth.ts).
// /api/notify is exact-match only: /api/notify/stream and /api/notify/recent are browser
// routes and must stay behind the session gate.
const PUBLIC_PATHS = [
  "/login",
  "/api/auth",
  "/api/tasks/agent-done",
  "/api/tasks/agent-spawn",
  "/api/paybox/connect/callback",
  "/api/connect/shipyard/callback",
  "/api/worker/tick",
  "/api/knowledge/ingest/email/tick",
  "/api/knowledge/sync/tick",
]
const PUBLIC_EXACT_PATHS = [
  "/",
  "/agents.md",
  "/llms.txt",
  "/manifest.webmanifest",
  "/api/agents/signup",
  "/api/notify",
  "/api/health",
  "/api/beacon_graphify",
  "/api/x402/directory",
]

// Signed-in users who are not yet allowed in may still reach these (redeeming an invite).
const SIGNED_IN_PATHS = ["/api/invites/redeem"]

// Home-node device routes authenticate per-route with the device bearer token and never accept a session.
// Exact paths only: /api/devices (list, create) and DELETE /api/devices/[id] stay behind the session gate.
const DEVICE_BEARER_PATTERNS = [
  /^\/api\/devices\/(heartbeat|claim|infer|pair)$/,
  /^\/api\/runs\/[^/]+\/(events|complete)$/,
]

// Dinghy connector routes authenticate per-route: pair with the one-time code, the rest with the connector bearer token.
// Exact paths only. /api/connector/setup (the owner's Settings card) stays behind the session gate.
const CONNECTOR_BEARER_PATTERNS = [
  /^\/api\/connector\/(pair|unlink|runs)$/,
  /^\/api\/connector\/approvals\/[^/]+\/decision$/,
]

// MCP & agent identity endpoints authenticate per-route with a workspace-scoped `dock_…`
// agent token (workspace_agent_tokens, minted at /api/agents/signup or /api/agent-tokens).
const AGENT_BEARER_PATTERNS = [/^\/api\/mcp$/, /^\/api\/agents\/me$/]

// Public read-only swarm receipts (/s/<38-char-base64url-token>), hosted Seller-Side x402 USDC
// product endpoints (/api/x402/<workspaceSlug>/<endpointSlug>), and HMAC-verified MoonPay Commerce
// webhooks (/api/webhooks/commerce/<workspaceUuid>). Anchored exact patterns only.
const PUBLIC_RECEIPT_PATTERNS = [
  /^\/s\/[A-Za-z0-9_-]{38}$/,
  /^\/api\/x402\/[a-z0-9][a-z0-9-]{1,38}[a-z0-9]\/[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/,
  /^\/api\/webhooks\/commerce\/[0-9a-fA-F-]{36}$/,
]

function isPublic(pathname: string): boolean {
  // The isolated fixture authenticates the exact connector bearer and signature in its handler.
  if (pathname === "/api/connector/inbox-briefs" && process.env.NODE_ENV === "test" &&
      process.env.DINGHY_FIXTURE_WATCH === "1") return true
  if (PUBLIC_EXACT_PATHS.includes(pathname)) return true
  if (PUBLIC_RECEIPT_PATTERNS.some((re) => re.test(pathname))) return true
  if (DEVICE_BEARER_PATTERNS.some((re) => re.test(pathname))) return true
  if (CONNECTOR_BEARER_PATTERNS.some((re) => re.test(pathname))) return true
  if (AGENT_BEARER_PATTERNS.some((re) => re.test(pathname))) return true
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function matches(pathname: string, list: string[]): boolean {
  return list.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  const response = NextResponse.next({ request })
  // Only immutable release ZIPs and the signed macOS appcast are public.
  // Return before session lookup: the native updater never sends account credentials.
  if (isDockMacUpdateAsset(pathname)) return response

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anon) {
    // Fail closed: without auth configured, nothing outside the public list is served.
    if (isPublic(pathname)) return response
    return NextResponse.json({ error: "Sign-in is not configured" }, { status: 503 })
  }

  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => {
        cookiesToSet.forEach(({ name, value, options }) => {
          request.cookies.set(name, value)
          response.cookies.set(name, value, options)
        })
      },
    },
  })

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (isPublic(pathname)) return response

  // Admin override: DOCK_OWNER_EMAIL has full access.
  if (user && isInstanceOwnerEmail(user.email, process.env.DOCK_OWNER_EMAIL)) {
    return response
  }

  if (user && matches(pathname, SIGNED_IN_PATHS)) return response

  // Beta members: on the allowlist (checked by RPC, RLS-safe), allowed on all 6 workspace-isolated surfaces.
  if (user) {
    const { data: isBeta } = await supabase.rpc("is_beta_member")
    if (isBeta === true) {
      if (isBetaPathAllowed(pathname)) return response
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "Not available on this account" }, { status: 403 })
      }
      return NextResponse.redirect(new URL("/work", request.url))
    }
    // Signed in as someone who is not allowed: end that session.
    await supabase.auth.signOut()
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 })
  }
  const login = new URL("/login", request.url)
  login.searchParams.set("next", `${pathname}${search}`)
  if (user) login.searchParams.set("denied", "1")
  return NextResponse.redirect(login)
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|fonts|.*\\.(?:png|jpg|jpeg|svg|webp|ico|mp4|woff2?)$).*)"],
}
