// Server-only orchestration for Dock's Entrepreneur USDC Revenue Rail:
//   - Per-workspace MoonPay Commerce + Solana/Base USDC receiving config (AES-256-GCM AAD-bound)
//   - Hosted Seller-Side x402 endpoint registry & atomic settlement ledger
//   - Approval-gated revenue proposals (`propose_x402_endpoint`, `propose_payout_change`)
//     bridged to both web `/inbox` (`public.decisions`) and Dinghy iMessage `Y/N` (`connector_approvals`)
//   - Venture P&L aggregator (`GET /api/pnl`)

import type { SupabaseClient } from "@supabase/supabase-js"
import {
  computeCommerceProposalHash,
  computeVenturePnl,
  deriveCommerceSealKey,
  deriveWorkspaceCommerceSlug,
  microToUsdc,
  parseCommerceConnectorAction,
  sealCommerceSecret,
  unsealCommerceSecret,
  validateBaseUsdcAddress,
  validateSolanaUsdcAddress,
  type CommerceProposal,
  type RevenueEventSample,
  type SpendRunSample,
  type UsdcNetwork,
  type VenturePnlReport,
} from "./commerce-rail.ts"
import { DECISION_DEFAULT_TTL_MS } from "./decisions.ts"
import { sendConnectorEvent } from "./connector-webhook.ts"
import { dockDecisionDeepLink } from "./dock-deep-links.ts"
import { claimPendingDecisionRow, rollbackDecisionRowToPending } from "./github-proposals-server.ts"

export const EVENT_COMMERCE_PROPOSAL_STAGED = "commerce_proposal_staged"
export const EVENT_COMMERCE_PROPOSAL_EXECUTED = "commerce_proposal_executed"

export interface CommerceConnectionView {
  connected: boolean
  workspaceSlug: string
  solanaUsdcAddress: string | null
  baseUsdcAddress: string | null
  commerceApiKeyPrefix: string | null
  webhookSecretConfigured: boolean
  commerceCheckoutBaseUrl: string | null
  webhookUrl: string
  sellerBaseUrl: string
  updatedAt: string | null
}

export interface HostedX402EndpointView {
  id: string
  slug: string
  title: string
  description: string
  priceUsdc: number
  priceMicroUsdc: number
  networks: UsdcNetwork[]
  payloadKind: "json" | "markdown"
  buoyListed: boolean
  status: "active" | "paused"
  callCount: number
  earnedUsdc: number
  publicUrl: string
  updatedAt: string
}

interface RawCommerceConnRow {
  id: string
  workspace_id: string
  owner_id: string
  workspace_slug: string
  solana_usdc_address: string | null
  base_usdc_address: string | null
  commerce_checkout_base_url: string | null
  api_key_prefix: string | null
  encrypted_api_key: string | null
  encrypted_webhook_secret: string | null
  updated_at: string
}

export function publicDockOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return (env.NEXT_PUBLIC_APP_URL?.trim() || "https://dock-harness.vercel.app").replace(/\/+$/, "")
}

export async function loadActiveCommerceRow(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<RawCommerceConnRow | null> {
  const { data, error } = await admin
    .from("workspace_commerce_connections")
    .select(
      "id, workspace_id, owner_id, workspace_slug, solana_usdc_address, base_usdc_address, commerce_checkout_base_url, api_key_prefix, encrypted_api_key, encrypted_webhook_secret, updated_at",
    )
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
    .maybeSingle()
  if (error || !data) return null
  return data as unknown as RawCommerceConnRow
}

export async function loadActiveCommerceBySlug(
  admin: SupabaseClient,
  workspaceSlug: string,
): Promise<RawCommerceConnRow | null> {
  const { data, error } = await admin
    .from("workspace_commerce_connections")
    .select(
      "id, workspace_id, owner_id, workspace_slug, solana_usdc_address, base_usdc_address, commerce_checkout_base_url, api_key_prefix, encrypted_api_key, encrypted_webhook_secret, updated_at",
    )
    .eq("workspace_slug", workspaceSlug.trim().toLowerCase())
    .is("revoked_at", null)
    .maybeSingle()
  if (error || !data) return null
  return data as unknown as RawCommerceConnRow
}

export async function getCommerceConnectionView(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<CommerceConnectionView> {
  const origin = publicDockOrigin()
  const row = await loadActiveCommerceRow(admin, workspaceId)
  const slug = row?.workspace_slug ?? deriveWorkspaceCommerceSlug(workspaceId)
  const hasAddress = Boolean(row?.solana_usdc_address || row?.base_usdc_address)

  return {
    connected: Boolean(row && (hasAddress || row.encrypted_api_key)),
    workspaceSlug: slug,
    solanaUsdcAddress: row?.solana_usdc_address ?? null,
    baseUsdcAddress: row?.base_usdc_address ?? null,
    commerceApiKeyPrefix: row?.api_key_prefix ?? null,
    webhookSecretConfigured: Boolean(row?.encrypted_webhook_secret),
    commerceCheckoutBaseUrl: row?.commerce_checkout_base_url ?? null,
    webhookUrl: `${origin}/api/webhooks/commerce/${workspaceId}`,
    sellerBaseUrl: `${origin}/api/x402/${slug}`,
    updatedAt: row?.updated_at ?? null,
  }
}

export async function upsertCommerceConnection(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    ownerId: string
    workspaceSlug?: string | null
    solanaUsdcAddress?: string | null
    baseUsdcAddress?: string | null
    commerceApiKey?: string | null
    commerceWebhookSecret?: string | null
    commerceCheckoutBaseUrl?: string | null
  },
): Promise<{ ok: true; view: CommerceConnectionView } | { ok: false; error: string }> {
  const existing = await loadActiveCommerceRow(admin, input.workspaceId)

  let sol: string | null = existing?.solana_usdc_address ?? null
  if (input.solanaUsdcAddress !== undefined) {
    if (!input.solanaUsdcAddress || !input.solanaUsdcAddress.trim()) {
      sol = null
    } else {
      const r = validateSolanaUsdcAddress(input.solanaUsdcAddress)
      if (!r.ok) return r
      sol = r.address
    }
  }

  let base: string | null = existing?.base_usdc_address ?? null
  if (input.baseUsdcAddress !== undefined) {
    if (!input.baseUsdcAddress || !input.baseUsdcAddress.trim()) {
      base = null
    } else {
      const r = validateBaseUsdcAddress(input.baseUsdcAddress)
      if (!r.ok) return r
      base = r.address
    }
  }

  const key32 = deriveCommerceSealKey(process.env)
  let encryptedApiKey = existing?.encrypted_api_key ?? null
  let apiKeyPrefix = existing?.api_key_prefix ?? null
  if (typeof input.commerceApiKey === "string" && input.commerceApiKey.trim()) {
    const cleanKey = input.commerceApiKey.trim()
    if (cleanKey.length < 8) return { ok: false, error: "MoonPay Commerce API key is too short." }
    encryptedApiKey = sealCommerceSecret(cleanKey, key32, input.workspaceId)
    apiKeyPrefix = `${cleanKey.slice(0, 6)}...${cleanKey.slice(-4)}`
  }

  let encryptedWebhookSecret = existing?.encrypted_webhook_secret ?? null
  if (typeof input.commerceWebhookSecret === "string" && input.commerceWebhookSecret.trim()) {
    const cleanSecret = input.commerceWebhookSecret.trim()
    if (cleanSecret.length < 8) return { ok: false, error: "Webhook signing secret must be at least 8 characters." }
    encryptedWebhookSecret = sealCommerceSecret(cleanSecret, key32, input.workspaceId)
  }

  if (!sol && !base && !encryptedApiKey) {
    return { ok: false, error: "Provide a Solana USDC address, Base USDC address, or MoonPay Commerce API key." }
  }

  const slug = deriveWorkspaceCommerceSlug(
    input.workspaceId,
    input.workspaceSlug ?? existing?.workspace_slug ?? null,
  )
  const checkoutBase =
    input.commerceCheckoutBaseUrl !== undefined
      ? input.commerceCheckoutBaseUrl?.trim() || null
      : existing?.commerce_checkout_base_url ?? null

  const nowIso = new Date().toISOString()

  if (existing) {
    const { error } = await admin
      .from("workspace_commerce_connections")
      .update({
        workspace_slug: slug,
        solana_usdc_address: sol,
        base_usdc_address: base,
        commerce_checkout_base_url: checkoutBase,
        api_key_prefix: apiKeyPrefix,
        encrypted_api_key: encryptedApiKey,
        encrypted_webhook_secret: encryptedWebhookSecret,
        updated_at: nowIso,
      })
      .eq("id", existing.id)
    if (error) return { ok: false, error: error.message }
  } else {
    const { error } = await admin.from("workspace_commerce_connections").insert({
      workspace_id: input.workspaceId,
      owner_id: input.ownerId,
      workspace_slug: slug,
      solana_usdc_address: sol,
      base_usdc_address: base,
      commerce_checkout_base_url: checkoutBase,
      api_key_prefix: apiKeyPrefix,
      encrypted_api_key: encryptedApiKey,
      encrypted_webhook_secret: encryptedWebhookSecret,
    })
    if (error) return { ok: false, error: error.message }
  }

  return { ok: true, view: await getCommerceConnectionView(admin, input.workspaceId) }
}

export async function disconnectCommerceConnection(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<boolean> {
  const { error } = await admin
    .from("workspace_commerce_connections")
    .update({
      revoked_at: new Date().toISOString(),
      encrypted_api_key: null,
      encrypted_webhook_secret: null,
    })
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
  return !error
}

export async function unsealWorkspaceWebhookSecret(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<string | null> {
  const row = await loadActiveCommerceRow(admin, workspaceId)
  if (!row?.encrypted_webhook_secret) return null
  try {
    const key32 = deriveCommerceSealKey(process.env)
    return unsealCommerceSecret(row.encrypted_webhook_secret, key32, workspaceId)
  } catch {
    return null
  }
}

// ── Inbound USDC Revenue Settlement & Venture P&L ────────────────────────────

export async function recordSettledUsdcRevenue(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    ownerId: string
    projectId?: string | null
    endpointId?: string | null
    source: "moonpay_commerce" | "x402"
    network: UsdcNetwork
    amountMicroUsdc: number
    externalEventId: string
    payerAddress?: string | null
    txSignature?: string | null
    memo?: string | null
    metadata?: Record<string, unknown>
  },
): Promise<{ inserted: boolean; id: string | null }> {
  const { data, error } = await admin
    .from("workspace_revenue_events")
    .insert({
      workspace_id: input.workspaceId,
      owner_id: input.ownerId,
      project_id: input.projectId ?? null,
      endpoint_id: input.endpointId ?? null,
      source: input.source,
      network: input.network,
      asset: "USDC",
      amount_micro_usdc: Math.round(input.amountMicroUsdc),
      external_event_id: input.externalEventId,
      payer_address: input.payerAddress ?? null,
      tx_signature: input.txSignature ?? null,
      memo: input.memo ?? null,
      metadata: input.metadata ?? {},
    })
    .select("id")
    .maybeSingle()

  if (error) {
    // Unique constraint 23505 = idempotent replay, not an error
    if (String(error.code) === "23505") {
      return { inserted: false, id: null }
    }
    throw new Error(`revenue insert failed: ${error.message}`)
  }

  if (input.endpointId) {
    const { data: ep } = await admin
      .from("x402_product_endpoints")
      .select("call_count, earned_micro_usdc")
      .eq("id", input.endpointId)
      .maybeSingle()
    if (ep) {
      const prevCalls = Number((ep as { call_count?: unknown }).call_count ?? 0)
      const prevEarned = Number((ep as { earned_micro_usdc?: unknown }).earned_micro_usdc ?? 0)
      await admin
        .from("x402_product_endpoints")
        .update({
          call_count: prevCalls + 1,
          earned_micro_usdc: prevEarned + Math.round(input.amountMicroUsdc),
          updated_at: new Date().toISOString(),
        })
        .eq("id", input.endpointId)
    }
  }

  return { inserted: true, id: (data as { id?: string } | null)?.id ?? null }
}

export async function listWorkspaceX402Endpoints(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<HostedX402EndpointView[]> {
  const origin = publicDockOrigin()
  const conn = await loadActiveCommerceRow(admin, workspaceId)
  const wsSlug = conn?.workspace_slug ?? deriveWorkspaceCommerceSlug(workspaceId)

  const { data, error } = await admin
    .from("x402_product_endpoints")
    .select(
      "id, slug, title, description, price_micro_usdc, networks, payload_kind, buoy_listed, status, call_count, earned_micro_usdc, updated_at",
    )
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .limit(50)

  if (error || !Array.isArray(data)) return []

  return (data as Array<Record<string, unknown>>).map((r) => {
    const slug = String(r.slug ?? "")
    const micro = Number(r.price_micro_usdc ?? 0)
    const earnedMicro = Number(r.earned_micro_usdc ?? 0)
    const nets = Array.isArray(r.networks)
      ? (r.networks.filter((n) => n === "solana" || n === "base") as UsdcNetwork[])
      : (["solana", "base"] as UsdcNetwork[])

    return {
      id: String(r.id ?? ""),
      slug,
      title: String(r.title ?? ""),
      description: String(r.description ?? ""),
      priceUsdc: microToUsdc(micro),
      priceMicroUsdc: micro,
      networks: nets,
      payloadKind: r.payload_kind === "markdown" ? "markdown" : "json",
      buoyListed: Boolean(r.buoy_listed),
      status: r.status === "paused" ? "paused" : "active",
      callCount: Number(r.call_count ?? 0),
      earnedUsdc: microToUsdc(earnedMicro),
      publicUrl: `${origin}/api/x402/${wsSlug}/${slug}`,
      updatedAt: String(r.updated_at ?? ""),
    }
  })
}

export interface WorkspaceVenturePnlBundle {
  pnl: VenturePnlReport
  endpoints: HostedX402EndpointView[]
  recentInflows: Array<{
    id: string
    source: "moonpay_commerce" | "x402"
    network: UsdcNetwork
    amountUsdc: number
    memo: string | null
    txSignature: string | null
    occurredAt: string
  }>
}

export async function loadWorkspaceVenturePnl(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<WorkspaceVenturePnlBundle> {
  const [{ data: revRows }, { data: runRows }, endpoints] = await Promise.all([
    admin
      .from("workspace_revenue_events")
      .select("id, source, network, amount_micro_usdc, project_id, endpoint_id, memo, tx_signature, occurred_at")
      .eq("workspace_id", workspaceId)
      .order("occurred_at", { ascending: false })
      .limit(500),
    admin
      .from("task_runs")
      .select("spent_cents, created_at, project_id")
      .eq("workspace_id", workspaceId)
      .gt("spent_cents", 0)
      .order("created_at", { ascending: false })
      .limit(1000),
    listWorkspaceX402Endpoints(admin, workspaceId),
  ])

  const revenues: RevenueEventSample[] = ((revRows ?? []) as Array<Record<string, unknown>>).map((r) => ({
    source: r.source === "moonpay_commerce" ? "moonpay_commerce" : "x402",
    network: r.network === "base" ? "base" : "solana",
    amountMicroUsdc: Number(r.amount_micro_usdc ?? 0),
    occurredAt: String(r.occurred_at ?? ""),
    projectId: typeof r.project_id === "string" ? r.project_id : null,
    endpointId: typeof r.endpoint_id === "string" ? r.endpoint_id : null,
    memo: typeof r.memo === "string" ? r.memo : null,
  }))

  const spends: SpendRunSample[] = ((runRows ?? []) as Array<Record<string, unknown>>).map((s) => ({
    spentCents: Number(s.spent_cents ?? 0),
    createdAt: String(s.created_at ?? ""),
    projectId: typeof s.project_id === "string" ? s.project_id : null,
  }))

  const pnl = computeVenturePnl({ revenues, spends })

  const recentInflows = ((revRows ?? []) as Array<Record<string, unknown>>).slice(0, 12).map((r) => ({
    id: String(r.id ?? ""),
    source: (r.source === "moonpay_commerce" ? "moonpay_commerce" : "x402") as "moonpay_commerce" | "x402",
    network: (r.network === "base" ? "base" : "solana") as UsdcNetwork,
    amountUsdc: microToUsdc(Number(r.amount_micro_usdc ?? 0)),
    memo: typeof r.memo === "string" ? r.memo : null,
    txSignature: typeof r.tx_signature === "string" ? r.tx_signature : null,
    occurredAt: String(r.occurred_at ?? ""),
  }))

  return { pnl, endpoints, recentInflows }
}

// ── Stage & Execute Approval-Gated Commerce Proposals (Inbox + Dinghy Y/N) ───

export async function stageCommerceProposalDecision(params: {
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  runId: string | null
  proposal: CommerceProposal
}): Promise<{ decisionId: string; artifactRef: string; artifactHash: string }> {
  const hash = computeCommerceProposalHash(params.proposal)
  const expiresAt = new Date(Date.now() + DECISION_DEFAULT_TTL_MS).toISOString()

  const prop = params.proposal
  const artifactRef =
    prop.kind === "x402_endpoint"
      ? `commerce:x402:${prop.slug}`
      : `commerce:payout:${params.workspaceId}`

  const title =
    prop.kind === "x402_endpoint"
      ? `Publish x402 USDC endpoint /${prop.slug} ($${prop.priceUsdc} USDC)`
      : "Update venture USDC payout address"

  const summary =
    prop.kind === "x402_endpoint"
      ? [
          `Endpoint: ${prop.title} (slug: ${prop.slug})`,
          `Price: $${prop.priceUsdc} USDC per call (${prop.networks.join(" -> ")})`,
          prop.buoyListed
            ? "Marketplace: Opted in to Buoy x402 directory"
            : "Marketplace: Private workspace endpoint",
          prop.description ? `Description: ${prop.description}` : null,
        ]
          .filter(Boolean)
          .join("\n")
      : [
          `Reason: ${prop.reason}`,
          prop.solanaUsdcAddress ? `Solana USDC: ${prop.solanaUsdcAddress}` : null,
          prop.baseUsdcAddress ? `Base USDC: ${prop.baseUsdcAddress}` : null,
        ]
          .filter(Boolean)
          .join("\n")

  const isEndpoint = prop.kind === "x402_endpoint"

  const { data: decisionRow, error } = await params.admin
    .from("decisions")
    .insert({
      workspace_id: params.workspaceId,
      owner_id: params.ownerId,
      kind: "approval",
      title: title.slice(0, 280),
      summary: summary.slice(0, 2000),
      artifact_ref: artifactRef,
      artifact_hash: hash,
      requested_by_run: params.runId,
      options: [
        { id: "approve", label: isEndpoint ? "Publish x402 endpoint" : "Approve payout update" },
        { id: "request_changes", label: "Reject" },
      ],
      status: "pending",
      expires_at: expiresAt,
    })
    .select("id")
    .single()

  if (error || !decisionRow) {
    throw new Error(`Could not stage commerce decision: ${error?.message ?? "no row"}`)
  }
  const decisionId = String((decisionRow as { id: string }).id)

  // Persist full proposal payload in `memory_items` or `task_run_events` so execution
  // works identically whether staged from a worker run (`runId` present) or Chief chat!
  if (params.runId) {
    await params.admin.from("task_run_events").insert({
      run_id: params.runId,
      kind: EVENT_COMMERCE_PROPOSAL_STAGED,
      data: {
        decisionId,
        artifactRef,
        artifactHash: hash,
        proposal: params.proposal,
      },
    })
  } else {
    await params.admin.from("memory_items").insert({
      owner_id: params.ownerId,
      workspace_id: params.workspaceId,
      project_id: null,
      scope: "fact",
      type: "event",
      content: `[commerce_proposal:${decisionId}] ${JSON.stringify({ artifactHash: hash, proposal: params.proposal })}`,
      conversation_id: null,
    })
  }

  // Bridge to Dinghy iMessage if this workspace has a live Dinghy pairing!
  const { data: liveConn } = await params.admin
    .from("dock_connections")
    .select("id, link_ref")
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
    .maybeSingle()

  if (liveConn) {
    const conn = liveConn as { id: string; link_ref: string }
    const targetLabel = prop.kind === "x402_endpoint" ? `/${prop.slug}` : "USDC payout"
    const amountText = prop.kind === "x402_endpoint" ? `$${prop.priceUsdc} USDC/call` : null
    const destinationLabel = prop.kind === "x402_endpoint" ? `/${prop.slug}` : "Venture Wallet"
    const actionPayload = {
      kind: "commerce_proposal",
      decisionId,
      proposalKind: prop.kind,
      targetLabel,
    }
    const { data: approvalRow } = await params.admin
      .from("connector_approvals")
      .insert({
        workspace_id: params.workspaceId,
        owner_id: params.ownerId,
        connection_id: conn.id,
        run_id: params.runId,
        action: actionPayload,
        label: isEndpoint ? "x402 Endpoint" : "USDC Payout",
        details_hash: hash,
        status: "pending",
        expires_at: expiresAt,
      })
      .select("id")
      .maybeSingle()

    if (approvalRow) {
      const approvalId = String((approvalRow as { id: string }).id)
      await sendConnectorEvent({
        secret: process.env.DINGHY_WEBHOOK_SECRET,
        url: process.env.DINGHY_WEBHOOK_URL,
        type: "approval.requested",
        linkRef: conn.link_ref,
        workspaceId: params.workspaceId,
        data: {
          approval_id: approvalId,
          label: isEndpoint ? "x402 Endpoint" : "USDC Payout",
          action: title,
          amount_text: amountText,
          destination: destinationLabel,
          details_hash: hash,
          expires_at: expiresAt,
          card_url: dockDecisionDeepLink(publicDockOrigin(), decisionId),
        },
      }).catch(() => null)
    }
  }

  return { decisionId, artifactRef, artifactHash: hash }
}

export async function findCommerceProposalForDecision(
  admin: SupabaseClient,
  decision: { id: string; workspaceId: string; requestedByRun: string | null },
): Promise<{ proposal: CommerceProposal; currentHash: string } | null> {
  if (decision.requestedByRun) {
    const { data } = await admin
      .from("task_run_events")
      .select("data")
      .eq("run_id", decision.requestedByRun)
      .eq("kind", EVENT_COMMERCE_PROPOSAL_STAGED)
      .order("created_at", { ascending: false })
      .limit(10)
    for (const row of (data ?? []) as Array<{ data?: Record<string, unknown> }>) {
      if (row.data?.decisionId === decision.id && row.data?.proposal) {
        const proposal = row.data.proposal as CommerceProposal
        return { proposal, currentHash: computeCommerceProposalHash(proposal) }
      }
    }
  }

  const { data: memRows } = await admin
    .from("memory_items")
    .select("content")
    .eq("workspace_id", decision.workspaceId)
    .like("content", `[commerce_proposal:${decision.id}]%`)
    .limit(1)
  const raw = (memRows?.[0] as { content?: string } | undefined)?.content ?? ""
  const idx = raw.indexOf("] ")
  if (idx > 0) {
    try {
      const parsed = JSON.parse(raw.slice(idx + 2)) as { proposal?: CommerceProposal }
      if (parsed.proposal) {
        return { proposal: parsed.proposal, currentHash: computeCommerceProposalHash(parsed.proposal) }
      }
    } catch {
      return null
    }
  }
  return null
}

export interface ExecutedCommerceArtifact {
  kind: CommerceProposal["kind"]
  summaryText: string
  publicUrl?: string
}

export async function executeApprovedCommerceProposal(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    ownerId: string
    decisionId: string
    proposal: CommerceProposal
  },
): Promise<ExecutedCommerceArtifact> {
  if (params.proposal.kind === "payout_change") {
    const res = await upsertCommerceConnection(admin, {
      workspaceId: params.workspaceId,
      ownerId: params.ownerId,
      ...(params.proposal.solanaUsdcAddress ? { solanaUsdcAddress: params.proposal.solanaUsdcAddress } : {}),
      ...(params.proposal.baseUsdcAddress ? { baseUsdcAddress: params.proposal.baseUsdcAddress } : {}),
    })
    if (!res.ok) throw new Error(res.error)
    return {
      kind: "payout_change",
      summaryText: "Approved and updated venture USDC payout wallet.",
    }
  }

  // Ensure workspace has a commerce connection with at least one receiving address
  const conn = await loadActiveCommerceRow(admin, params.workspaceId)
  if (!conn || (!conn.solana_usdc_address && !conn.base_usdc_address)) {
    throw new Error("Connect a Solana or Base USDC receiving address in Settings -> Connections before publishing an x402 endpoint.")
  }

  const nowIso = new Date().toISOString()
  const { error } = await admin.from("x402_product_endpoints").upsert(
    {
      workspace_id: params.workspaceId,
      owner_id: params.ownerId,
      project_id: params.proposal.projectId,
      slug: params.proposal.slug,
      title: params.proposal.title,
      description: params.proposal.description,
      price_micro_usdc: params.proposal.priceMicroUsdc,
      networks: params.proposal.networks,
      payload_kind: params.proposal.payloadKind,
      response_payload: params.proposal.responsePayload,
      buoy_listed: params.proposal.buoyListed,
      status: "active",
      created_by_decision: params.decisionId,
      updated_at: nowIso,
    },
    { onConflict: "workspace_id,slug" },
  )
  if (error) throw new Error(`Could not publish x402 endpoint: ${error.message}`)

  const publicUrl = `${publicDockOrigin()}/api/x402/${conn.workspace_slug}/${params.proposal.slug}`
  return {
    kind: "x402_endpoint",
    publicUrl,
    summaryText: `Live x402 USDC endpoint ($${params.proposal.priceUsdc} USDC/call): ${publicUrl}`,
  }
}

export async function decideCommerceConnectorApproval(
  admin: SupabaseClient,
  params: {
    approval: {
      id: string
      workspaceId: string
      ownerId: string
      runId: string | null
      action: unknown
      detailsHash: string
      status: string
      expiresAt: string
    }
    decision: "approve" | "reject"
    expectedDetailsHash: string
    feedback?: string | null
  },
): Promise<{ status: number; body: Record<string, unknown>; rejectedContext?: string }> {
  const action = parseCommerceConnectorAction(params.approval.action)
  if (!action) return { status: 400, body: { error: "Invalid commerce connector action" } }

  if (params.approval.status !== "pending") {
    return { status: 409, body: { error: "Approval already decided" } }
  }
  if (new Date(params.approval.expiresAt).getTime() <= Date.now()) {
    await admin
      .from("connector_approvals")
      .update({ status: "expired", decided_at: new Date().toISOString() })
      .eq("id", params.approval.id)
    return { status: 410, body: { error: "Approval expired" } }
  }
  if (params.expectedDetailsHash !== params.approval.detailsHash) {
    return { status: 422, body: { error: "Approval details changed; review again" } }
  }

  const found = await findCommerceProposalForDecision(admin, {
    id: action.decisionId,
    workspaceId: params.approval.workspaceId,
    requestedByRun: params.approval.runId,
  })
  if (!found || found.currentHash !== params.expectedDetailsHash) {
    return { status: 422, body: { error: "Stored proposal changed or missing" } }
  }

  const decidedAt = new Date().toISOString()
  const nextDecisionStatus = params.decision === "approve" ? "approved" : "changes_requested"
  const won = await claimPendingDecisionRow(admin, {
    decisionId: action.decisionId,
    nextStatus: nextDecisionStatus,
    actorId: params.approval.ownerId,
    decidedAt,
  })
  if (!won) {
    return { status: 409, body: { error: "Decision already resolved" } }
  }

  let executed: ExecutedCommerceArtifact | null = null
  if (params.decision === "approve") {
    try {
      executed = await executeApprovedCommerceProposal(admin, {
        workspaceId: params.approval.workspaceId,
        ownerId: params.approval.ownerId,
        decisionId: action.decisionId,
        proposal: found.proposal,
      })
    } catch (err) {
      await rollbackDecisionRowToPending(admin, action.decisionId)
      return {
        status: 422,
        body: { error: err instanceof Error ? err.message : "Execution failed" },
      }
    }
  }

  const connStatus = params.decision === "approve" ? "approved" : "rejected"
  await admin
    .from("connector_approvals")
    .update({ status: connStatus, decided_at: decidedAt })
    .eq("id", params.approval.id)

  const cleanFeedback =
    params.decision === "reject" && typeof params.feedback === "string" && params.feedback.trim()
      ? params.feedback.trim()
      : null

  await admin.from("decision_verdicts").insert({
    decision_id: action.decisionId,
    workspace_id: params.approval.workspaceId,
    actor_id: params.approval.ownerId,
    verdict: params.decision === "approve" ? "approve" : "request_changes",
    status: nextDecisionStatus,
    artifact_hash: found.currentHash,
    reason: params.decision === "reject" ? (cleanFeedback ?? "Rejected via Dinghy iMessage") : null,
    note: executed?.summaryText ?? (cleanFeedback ? `Founder coaching via Dinghy: ${cleanFeedback}` : null),
  })

  const rejectedContext =
    found.proposal.kind === "x402_endpoint"
      ? `x402 USDC endpoint /${found.proposal.slug} ("${found.proposal.title}" at $${found.proposal.priceUsdc} USDC/call)`
      : "venture USDC payout wallet proposal"

  return {
    status: 200,
    body: {
      status: connStatus,
      ...(executed ? { summary_text: executed.summaryText, public_url: executed.publicUrl } : {}),
    },
    ...(params.decision === "reject" ? { rejectedContext } : {}),
  }
}
