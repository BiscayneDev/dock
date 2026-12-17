// Server-only: Per-workspace PayBox Passkey Wallet OAuth storage on Supabase
// (`public.workspace_paybox_connections`), sealed with AES-256-GCM (`pbxv1.*`,
// AAD-bound to workspace_id). Replaces ephemeral/shared process memory on Vercel.

import type { SupabaseClient } from "@supabase/supabase-js"
import type { PayboxOauth } from "./paybox-connect.ts"
import {
  deriveIntegrationSealKey,
  sealWorkspaceSecret,
  unsealWorkspaceSecret,
} from "./oauth-pkce.ts"

export interface WorkspacePayboxView {
  connected: boolean
  walletCredentialId: string | null
  walletAddress: string | null
  network: "mainnet" | "devnet"
  hasSigningKey: boolean
  createdAt: string | null
}

export interface SealedPayboxBundle {
  oauth: PayboxOauth
  signingKey?: string | null
}

interface StoredPayboxRow {
  id: string
  workspace_id: string
  owner_id: string
  wallet_credential_id: string | null
  wallet_address: string | null
  network: "mainnet" | "devnet"
  encrypted_oauth: string
  created_at: string
  updated_at: string
}

async function loadActivePayboxRow(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<StoredPayboxRow | null> {
  const { data, error } = await admin
    .from("workspace_paybox_connections")
    .select("id, workspace_id, owner_id, wallet_credential_id, wallet_address, network, encrypted_oauth, created_at, updated_at")
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
    .maybeSingle()
  if (error || !data) return null
  return data as unknown as StoredPayboxRow
}

export async function getWorkspacePayboxView(
  admin: SupabaseClient,
  params: { workspaceId: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<WorkspacePayboxView> {
  const row = await loadActivePayboxRow(admin, params.workspaceId)
  if (!row) {
    return {
      connected: false,
      walletCredentialId: null,
      walletAddress: null,
      network: env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet",
      hasSigningKey: false,
      createdAt: null,
    }
  }

  let hasSigningKey = false
  try {
    const key32 = deriveIntegrationSealKey("paybox", env)
    const parsed = JSON.parse(
      unsealWorkspaceSecret("pbxv1", row.encrypted_oauth, key32, params.workspaceId),
    ) as SealedPayboxBundle
    hasSigningKey = Boolean(parsed.signingKey)
  } catch {
    hasSigningKey = false
  }

  return {
    connected: true,
    walletCredentialId: row.wallet_credential_id,
    walletAddress: row.wallet_address,
    network: row.network === "devnet" ? "devnet" : "mainnet",
    hasSigningKey,
    createdAt: row.created_at,
  }
}

export async function loadWorkspacePayboxSecrets(
  admin: SupabaseClient,
  params: { workspaceId: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  rowId: string
  ownerId: string
  updatedAt: string
  oauth: PayboxOauth
  signingKey: string | null
  walletCredentialId: string | null
  walletAddress: string | null
  network: "mainnet" | "devnet"
} | null> {
  const row = await loadActivePayboxRow(admin, params.workspaceId)
  if (!row) return null
  try {
    const key32 = deriveIntegrationSealKey("paybox", env)
    const parsed = JSON.parse(
      unsealWorkspaceSecret("pbxv1", row.encrypted_oauth, key32, params.workspaceId),
    ) as SealedPayboxBundle
    return {
      rowId: row.id,
      ownerId: row.owner_id,
      updatedAt: row.updated_at,
      oauth: parsed.oauth,
      signingKey: parsed.signingKey ?? null,
      walletCredentialId: row.wallet_credential_id,
      walletAddress: row.wallet_address,
      network: row.network === "devnet" ? "devnet" : "mainnet",
    }
  } catch {
    return null
  }
}

// Refresh or key rotation must preserve the exact connection and lose races to revocation.
export async function updateWorkspacePayboxBundle(
  admin: SupabaseClient,
  workspaceId: string,
  current: NonNullable<Awaited<ReturnType<typeof loadWorkspacePayboxSecrets>>>,
  bundle: SealedPayboxBundle,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const key = deriveIntegrationSealKey("paybox", env)
  const encrypted = sealWorkspaceSecret("pbxv1", JSON.stringify(bundle), key, workspaceId)
  const { data, error } = await admin.from("workspace_paybox_connections")
    .update({ encrypted_oauth: encrypted, updated_at: new Date().toISOString() })
    .eq("id", current.rowId).eq("workspace_id", workspaceId).eq("owner_id", current.ownerId)
    .eq("updated_at", current.updatedAt).is("revoked_at", null).select("id").maybeSingle()
  return !error && data?.id === current.rowId
}

export async function saveWorkspacePayboxConnection(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    ownerId: string
    oauth: PayboxOauth
    signingKey?: string | null
    walletCredentialId?: string | null
    walletAddress?: string | null
    network?: "mainnet" | "devnet"
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: boolean; error?: string }> {
  const key32 = deriveIntegrationSealKey("paybox", env)
  const bundle: SealedPayboxBundle = {
    oauth: params.oauth,
    signingKey: params.signingKey ?? null,
  }
  const encrypted = sealWorkspaceSecret("pbxv1", JSON.stringify(bundle), key32, params.workspaceId)
  const nowIso = new Date().toISOString()

  const { error: revokeError } = await admin
    .from("workspace_paybox_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)

  if (revokeError) return { ok: false }
  const { error } = await admin.from("workspace_paybox_connections").insert({
    workspace_id: params.workspaceId,
    owner_id: params.ownerId,
    wallet_credential_id:
      params.walletCredentialId ?? null,
    wallet_address:
      params.walletAddress ?? null,
    network: params.network ?? (env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet"),
    encrypted_oauth: encrypted,
  })

  return error ? { ok: false, error: error.message } : { ok: true }
}

export async function updateWorkspacePayboxWalletSelection(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    walletCredentialId: string | null
    walletAddress?: string | null
  },
): Promise<{ ok: boolean }> {
  const patch: Record<string, unknown> = {
    wallet_credential_id: params.walletCredentialId,
    updated_at: new Date().toISOString(),
  }
  if (params.walletAddress !== undefined) {
    patch.wallet_address = params.walletAddress
  }
  const { error } = await admin
    .from("workspace_paybox_connections")
    .update(patch)
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
  return { ok: !error }
}

export async function disconnectWorkspacePaybox(
  admin: SupabaseClient,
  params: { workspaceId: string },
): Promise<{ ok: boolean }> {
  const nowIso = new Date().toISOString()
  const { error } = await admin
    .from("workspace_paybox_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
  return { ok: !error }
}

// SDK 0.1.0 returns ClientGrantSummary[] and leaves credential.metadata untyped.
// Require the selected network explicitly. Never infer a Solana wallet from a label.
export async function listPayboxCredentialsForToken(
  accessToken: string,
  _signingKey?: string | null,
  network: "mainnet" | "devnet" = process.env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet",
  fetchImpl: typeof fetch = fetch,
) {
  try {
    const [{ PayboxClient }, { PublicKey }] = await Promise.all([import("@paybox-sh/sdk"), import("@solana/web3.js")])
    const client = new PayboxClient({
      baseUrl: process.env.PAYBOX_BASE_URL ?? "https://api.paybox.sh",
      token: accessToken,
      fetchImpl: (url, init) => fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
    })
    const chain = network === "devnet" ? "solana:devnet" : "solana:mainnet-beta"
    const grants = await client.listCredentials()
    return grants.flatMap(({ credential: c, grant }) => {
      if (!c?.id || c.disabled_at !== null || c.credential_type !== "wallet" ||
          grant?.credential_id !== c.id || !["autonomous","always_approve"].includes(grant.approval_mode)) return []
      const { chains, address } = c.metadata
      let selected: unknown
      if (Array.isArray(chains) && chains.includes(chain)) selected = address
      else if (chains && typeof chains === "object" && Object.prototype.hasOwnProperty.call(chains, chain)) {
        const binding = (chains as Record<string,unknown>)[chain]
        selected = binding && typeof binding === "object" && "address" in binding ? binding.address : binding
      }
      if (typeof selected !== "string" || (address !== undefined && address !== selected) ||
          !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(selected)) return []
      try {
        if (!PublicKey.isOnCurve(new PublicKey(selected))) return []
      } catch { return [] }
      return [{ id: c.id, label: c.name, kind: c.credential_type, address: selected, approvalMode: grant.approval_mode }]
    })
  } catch {
    return []
  }
}
