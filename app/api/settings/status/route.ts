import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { connectionView } from "@/lib/shipyard-connect-server"
import { getGithubConnectionView } from "@/lib/github-connect-server"
import { getGoogleConnectionView } from "@/lib/google-connect-server"
import { getWorkspacePayboxView } from "@/lib/paybox-workspace-server"
import { getCommerceConnectionView } from "@/lib/commerce-rail-server"
import { connectionStatus } from "@/lib/connector"

export const dynamic = "force-dynamic"

export interface ServiceStatus {
  id: string
  name: string
  description: string
  connected: boolean
  account?: string | null
  connectUrl?: string
  manageUrl?: string
  walletAddress?: string | null
  error?: string
}

function shortAddress(addr: string | null | undefined): string | null {
  if (!addr) return null
  const t = addr.trim()
  if (t.length <= 12) return t
  return `${t.slice(0, 4)}…${t.slice(-4)}`
}

/**
 * GET /api/settings/status — Cloud-native, workspace-isolated integration status
 * for every signed-in entrepreneur (Vercel production & local dev alike).
 * Powers both `/assistant` Composer `IntegrationPicker` and `Settings -> Connections`.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.json([] as ServiceStatus[], { status: 401 })
  }

  const admin = adminClient()
  const [shipyardConn, googleConn, githubConn, payboxConn, commerceConn, dinghyConn] =
    await Promise.all([
      connectionView(ctx.supabase, ctx.workspaceId).catch(() => ({ connected: false as const })),
      getGoogleConnectionView(admin, { workspaceId: ctx.workspaceId }).catch(() => ({
        connected: false,
        googleEmail: null,
        scopes: [],
        expiresAt: null,
        createdAt: null,
      })),
      getGithubConnectionView(admin, {
        workspaceId: ctx.workspaceId,
        isOwner: Boolean(ctx.isOwner),
      }).catch(() => ({
        connected: false,
        source: "none" as const,
        githubLogin: null,
        defaultRepo: null,
        tokenPrefix: null,
        scopes: [],
        createdAt: null,
      })),
      getWorkspacePayboxView(admin, { workspaceId: ctx.workspaceId }).catch(() => ({
        connected: false,
        walletCredentialId: null,
        walletAddress: null,
        network: "mainnet" as const,
        hasSigningKey: false,
        createdAt: null,
      })),
      getCommerceConnectionView(admin, ctx.workspaceId).catch(() => null),
      connectionStatus(ctx.supabase, ctx.workspaceId).catch(() => ({
        connected: false,
        linkedAt: null,
        lastSeenAt: null,
      })),
    ])

  const hasOwnerInferenceEnv = Boolean(
    ctx.isOwner &&
      (process.env.SHIPYARD_INFERENCE_API_KEY?.trim() ||
        process.env.SHIPYARD_INFERENCE_URL?.trim() ||
        process.env.SHIPYARD_ROUTE_KEY?.trim()),
  )
  const shipyardReady = shipyardConn.connected || hasOwnerInferenceEnv

  const walletAddr =
    payboxConn.walletAddress ||
    commerceConn?.solanaUsdcAddress ||
    commerceConn?.baseUsdcAddress ||
    null
  const walletReady = Boolean(payboxConn.connected || commerceConn?.connected)

  const statuses: ServiceStatus[] = [
    {
      id: "shipyard",
      name: "Shipyard Inference",
      description: shipyardConn.connected
        ? "Jev Auto Router · ZDR active"
        : shipyardReady
          ? "Gateway active · ZDR"
          : "Connect AI inference router",
      connected: shipyardReady,
      account: shipyardReady ? "Jev Auto" : null,
      connectUrl: "/api/connect/shipyard/start?returnTo=/assistant",
      manageUrl: "/settings",
    },
    {
      id: "google",
      name: "Google Calendar & Gmail",
      description: googleConn.connected
        ? googleConn.googleEmail ?? "Google Workspace connected"
        : "Connect Google Calendar & Gmail",
      connected: googleConn.connected,
      account: googleConn.googleEmail,
      connectUrl: "/api/connect/google/start?returnTo=/assistant",
      manageUrl: "/settings",
    },
    {
      id: "github",
      name: "GitHub",
      description: githubConn.connected
        ? `@${githubConn.githubLogin ?? "connected"}${githubConn.defaultRepo ? ` · ${githubConn.defaultRepo}` : ""}`
        : "Connect repos, PRs & issues",
      connected: githubConn.connected,
      account: githubConn.githubLogin ? `@${githubConn.githubLogin}` : null,
      connectUrl: "/api/connect/github/start?returnTo=/assistant",
      manageUrl: "/settings",
    },
    {
      id: "paybox",
      name: "PayBox & USDC Wallet",
      description: walletReady
        ? `${shortAddress(walletAddr) ?? "USDC rail active"} · Solana / Base`
        : "Connect passkey wallet & USDC rail",
      connected: walletReady,
      account: shortAddress(walletAddr),
      walletAddress: walletAddr,
      connectUrl: "/api/paybox/connect?returnTo=/assistant",
      manageUrl: "/settings",
    },
    {
      id: "dinghy",
      name: "Dinghy iMessage",
      description: dinghyConn.connected
        ? "Paired to iMessage"
        : "Pair iMessage approvals & alerts",
      connected: dinghyConn.connected,
      account: dinghyConn.connected ? "iMessage" : null,
      connectUrl: "/settings#dinghy",
      manageUrl: "/settings#dinghy",
    },
  ]

  return NextResponse.json(statuses, { headers: { "Cache-Control": "no-store" } })
}
