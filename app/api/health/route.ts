import { NextRequest, NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { deriveGithubSealKey } from "@/lib/github-connect"
import { inferenceOrigin } from "@/lib/shipyard-connect-server"

export const dynamic = "force-dynamic"

interface StoreProbe {
  ok: boolean
  table: string
  errorCode: string | null
}

async function probeTable(
  admin: ReturnType<typeof adminClient>,
  table: string,
  columns: string,
): Promise<StoreProbe> {
  try {
    const { error } = await admin.from(table).select(columns).limit(0)
    if (!error) return { ok: true, table, errorCode: null }
    return { ok: false, table, errorCode: String(error.code || "query_error").slice(0, 32) }
  } catch {
    return { ok: false, table, errorCode: "exception" }
  }
}

/**
 * GET /api/health — public stack canary for Dock.
 * With `?deep=1`, verifies PostgREST schema parity across all critical multi-tenant
 * tables (`workspace_github_connections`, `workspace_shipyard_connections`,
 * `connector_pairings`, `dock_connections`, `connector_approvals`, `decisions`,
 * `project_briefs`, `task_runs`, `memory_items`) and checks upstream
 * `shipyard-inference/healthz?deep=1`. Never exposes row data or secrets.
 */
export async function GET(request: NextRequest) {
  const deep = request.nextUrl.searchParams.get("deep") === "1"
  const authConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  )
  let githubCryptoConfigured = false
  try {
    githubCryptoConfigured = deriveGithubSealKey(process.env).length === 32
  } catch {
    githubCryptoConfigured = false
  }
  const shipyardCryptoConfigured = Boolean(process.env.SHIPYARD_CONNECT_ENC_KEY?.trim())

  if (!deep) {
    const ok = authConfigured
    return NextResponse.json(
      {
        status: ok ? "ok" : "degraded",
        authConfigured,
        githubCryptoConfigured,
        shipyardCryptoConfigured,
        checkedAt: new Date().toISOString(),
      },
      { status: ok ? 200 : 503 },
    )
  }

  const admin = adminClient()
  const [
    githubConnections,
    shipyardConnections,
    connectorPairings,
    dockConnections,
    connectorApprovals,
    decisions,
    briefs,
    taskRuns,
    memoryItems,
    commerceConnections,
    x402Endpoints,
    revenueEvents,
    upstreamGateway,
  ] = await Promise.all([
    probeTable(
      admin,
      "workspace_github_connections",
      "id,workspace_id,owner_id,github_login,default_repo,token_prefix,encrypted_token,scopes,created_at,revoked_at",
    ),
    probeTable(
      admin,
      "workspace_shipyard_connections",
      "workspace_id,owner,key_id,encrypted_key,scopes,budget_usd,revoked_at",
    ),
    probeTable(admin, "connector_pairings", "code_hash,workspace_id,owner_id,expires_at"),
    probeTable(admin, "dock_connections", "id,workspace_id,created_at,last_seen_at,revoked_at"),
    probeTable(
      admin,
      "connector_approvals",
      "id,workspace_id,owner_id,connection_id,action,status,details_hash",
    ),
    probeTable(
      admin,
      "decisions",
      "id,workspace_id,owner_id,kind,status,title,artifact_ref,artifact_hash",
    ),
    probeTable(
      admin,
      "project_briefs",
      "id,workspace_id,owner_id,goal,state,budget_cents,output_summary",
    ),
    probeTable(admin, "task_runs", "id,workspace_id,owner_id,agent_key,status,payload,spent_cents"),
    probeTable(admin, "memory_items", "id,workspace_id,owner_id,scope,type,content,created_at"),
    probeTable(
      admin,
      "workspace_commerce_connections",
      "id,workspace_id,owner_id,workspace_slug,solana_usdc_address,base_usdc_address,revoked_at",
    ),
    probeTable(
      admin,
      "x402_product_endpoints",
      "id,workspace_id,slug,title,price_micro_usdc,networks,status,call_count,earned_micro_usdc",
    ),
    probeTable(
      admin,
      "workspace_revenue_events",
      "id,workspace_id,source,network,asset,amount_micro_usdc,external_event_id,occurred_at",
    ),
    (async () => {
      try {
        const res = await fetch(`${inferenceOrigin()}/healthz?deep=1`, {
          signal: AbortSignal.timeout(5000),
          cache: "no-store",
        })
        return { ok: res.ok, status: res.status }
      } catch {
        return { ok: false, status: null as number | null }
      }
    })(),
  ])

  const stores = {
    githubConnections,
    shipyardConnections,
    connectorPairings,
    dockConnections,
    connectorApprovals,
    decisions,
    briefs,
    taskRuns,
    memoryItems,
    commerceConnections,
    x402Endpoints,
    revenueEvents,
  }
  const storesOk = Object.values(stores).every((s) => s.ok)
  const allOk = authConfigured && githubCryptoConfigured && storesOk && upstreamGateway.ok

  return NextResponse.json(
    {
      status: allOk ? "ok" : "degraded",
      authConfigured,
      githubCryptoConfigured,
      shipyardCryptoConfigured,
      upstreamGateway,
      stores,
      checkedAt: new Date().toISOString(),
    },
    { status: allOk ? 200 : 503 },
  )
}
