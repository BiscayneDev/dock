import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { connectionView } from "@/lib/shipyard-connect-server"
import { getGithubConnectionView } from "@/lib/github-connect-server"
import { connectionStatus } from "@/lib/connector"

export const dynamic = "force-dynamic"

export interface WorkspaceReadinessResponse {
  readyCount: number
  totalCount: 3
  inference: {
    ready: boolean
    mode: "workspace_key" | "instance_default" | "unconfigured"
    budgetUsd: number | null
  }
  github: {
    ready: boolean
    mode: "workspace_token" | "instance_owner_fallback" | "unconfigured"
    login: string | null
    defaultRepo: string | null
  }
  dinghy: {
    ready: boolean
    linkedAt: string | null
  }
}

/**
 * GET /api/connect/readiness — unified 3-pillar connection readiness for a workspace
 * (Shipyard Inference, GitHub repository access, and Dinghy iMessage pairing).
 * Strict tenant isolation: non-owner invitees never inherit owner `GITHUB_TOKEN` or
 * owner `SHIPYARD_INFERENCE_API_KEY` readiness badges unless they connect their own.
 */
export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const admin = adminClient()
  const [shipyardConn, githubConn, dinghyConn] = await Promise.all([
    connectionView(ctx.supabase, ctx.workspaceId).catch(() => ({ connected: false as const })),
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
    connectionStatus(ctx.supabase, ctx.workspaceId).catch(() => ({
      connected: false,
      linkedAt: null,
      lastSeenAt: null,
    })),
  ])

  const hasInstanceInference = Boolean(
    ctx.isOwner &&
      (process.env.SHIPYARD_INFERENCE_API_KEY?.trim() ||
        process.env.SHIPYARD_INFERENCE_URL?.trim() ||
        process.env.SHIPYARD_ROUTE_KEY?.trim()),
  )
  const inferenceMode: WorkspaceReadinessResponse["inference"]["mode"] = shipyardConn.connected
    ? "workspace_key"
    : hasInstanceInference
      ? "instance_default"
      : "unconfigured"
  const inferenceReady = inferenceMode !== "unconfigured"

  const githubMode: WorkspaceReadinessResponse["github"]["mode"] =
    githubConn.source === "workspace"
      ? "workspace_token"
      : githubConn.source === "instance_env"
        ? "instance_owner_fallback"
        : "unconfigured"
  const githubReady = githubConn.connected

  const dinghyReady = Boolean(dinghyConn.connected)

  const readyCount =
    (inferenceReady ? 1 : 0) + (githubReady ? 1 : 0) + (dinghyReady ? 1 : 0)

  const body: WorkspaceReadinessResponse = {
    readyCount,
    totalCount: 3,
    inference: {
      ready: inferenceReady,
      mode: inferenceMode,
      budgetUsd:
        shipyardConn.connected && typeof shipyardConn.budgetUsd === "number"
          ? shipyardConn.budgetUsd
          : null,
    },
    github: {
      ready: githubReady,
      mode: githubMode,
      login: githubConn.githubLogin ?? null,
      defaultRepo: githubConn.defaultRepo ?? null,
    },
    dinghy: {
      ready: dinghyReady,
      linkedAt: dinghyConn.linkedAt ?? null,
    },
  }

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } })
}
