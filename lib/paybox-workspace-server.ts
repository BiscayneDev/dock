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
}

async function loadActivePayboxRow(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<StoredPayboxRow | null> {
  const { data, error } = await admin
    .from("workspace_paybox_connections")
    .select("id, workspace_id, owner_id, wallet_credential_id, wallet_address, network, encrypted_oauth, created_at")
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
  const existing = await loadWorkspacePayboxSecrets(admin, { workspaceId: params.workspaceId }, env)
  const bundle: SealedPayboxBundle = {
    oauth: params.oauth,
    signingKey: params.signingKey !== undefined ? params.signingKey : (existing?.signingKey ?? null),
  }
  const encrypted = sealWorkspaceSecret("pbxv1", JSON.stringify(bundle), key32, params.workspaceId)
  const nowIso = new Date().toISOString()

  await admin
    .from("workspace_paybox_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)

  const { error } = await admin.from("workspace_paybox_connections").insert({
    workspace_id: params.workspaceId,
    owner_id: params.ownerId,
    wallet_credential_id:
      params.walletCredentialId !== undefined ? params.walletCredentialId : (existing?.walletCredentialId ?? null),
    wallet_address:
      params.walletAddress !== undefined ? params.walletAddress : (existing?.walletAddress ?? null),
    network: params.network ?? existing?.network ?? (env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet"),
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

export async function listPayboxCredentialsForToken(
  accessToken: string,
  signingKey?: string | null,
): Promise<Array<{ id: string; label?: string; kind?: string; address?: string }>> {
  try {
    const { PayboxClient } = await import("@paybox-sh/sdk")
    const client = new PayboxClient({
      baseUrl: process.env.PAYBOX_BASE_URL ?? "https://api.paybox.sh",
      token: accessToken,
      ...(signingKey ? { signingKey } : {}),
    })
    const result = (await client.listCredentials()) as unknown as {
      credentials?: Array<{
        credential?: {
          id?: string
          name?: string
          credential_type?: string
          metadata?: { address?: string }
        }
      }>
    }
    return (result.credentials ?? [])
      .filter((g) => Boolean(g.credential?.id))
      .map((g) => {
        const c = g.credential!
        return {
          id: c.id ?? "",
          label: c.name,
          kind: c.credential_type,
          address: c.metadata?.address,
        }
      })
  } catch {
    return []
  }
}
