// Server-only: Per-workspace GitHub connection orchestration (connect, verify,
// update default repo, disconnect, and strict tenant-isolated runtime lookup).
// Stores AES-256-GCM ciphertext (`ghv1.*`, AAD-bound to workspace_id) in
// `public.workspace_github_connections`. Never returns plaintext tokens to clients.

import type { SupabaseClient } from "@supabase/supabase-js"
import {
  deriveGithubSealKey,
  redactGithubSecrets,
  resolveEffectiveGithubConfig,
  sealGithubToken,
  unsealGithubToken,
  validateGithubPersonalToken,
  verifyGithubTokenAgainstApi,
  type WorkspaceGithubRuntimeConfig,
} from "./github-connect.ts"
import { validateRepoSlug } from "./github-proposals.ts"

export interface GithubConnectionView {
  connected: boolean
  source: "workspace" | "instance_env" | "none"
  githubLogin: string | null
  defaultRepo: string | null
  tokenPrefix: string | null
  scopes: string[]
  createdAt: string | null
}

interface StoredGithubRow {
  id: string
  workspace_id: string
  owner_id: string
  github_login: string
  default_repo: string | null
  token_prefix: string
  encrypted_token: string
  scopes: string[] | null
  created_at: string
}

async function loadActiveRow(admin: SupabaseClient, workspaceId: string): Promise<StoredGithubRow | null> {
  const { data, error } = await admin
    .from("workspace_github_connections")
    .select("id, workspace_id, owner_id, github_login, default_repo, token_prefix, encrypted_token, scopes, created_at")
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
    .maybeSingle()
  if (error || !data) return null
  return data as unknown as StoredGithubRow
}

async function lookupUserEmail(admin: SupabaseClient, userId: string): Promise<string | null> {
  try {
    const res = await admin.auth.admin.getUserById(userId)
    return res.data?.user?.email ?? null
  } catch {
    return null
  }
}

export async function getGithubConnectionView(
  admin: SupabaseClient,
  params: { workspaceId: string; isOwner: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<GithubConnectionView> {
  const row = await loadActiveRow(admin, params.workspaceId)
  if (row) {
    return {
      connected: true,
      source: "workspace",
      githubLogin: row.github_login,
      defaultRepo: row.default_repo,
      tokenPrefix: row.token_prefix,
      scopes: Array.isArray(row.scopes) ? row.scopes : [],
      createdAt: row.created_at,
    }
  }

  const envTok = (env.GITHUB_TOKEN ?? env.GH_TOKEN ?? "").trim()
  if (params.isOwner && envTok) {
    return {
      connected: true,
      source: "instance_env",
      githubLogin: "instance-env",
      defaultRepo: null,
      tokenPrefix: "GITHUB_TOKEN (env)",
      scopes: [],
      createdAt: null,
    }
  }

  return {
    connected: false,
    source: "none",
    githubLogin: null,
    defaultRepo: null,
    tokenPrefix: null,
    scopes: [],
    createdAt: null,
  }
}

export async function connectWorkspaceGithub(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    ownerId: string
    token: unknown
    defaultRepo?: unknown
  },
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; view: GithubConnectionView } | { ok: false; status: number; error: string }> {
  const tokenCheck = validateGithubPersonalToken(params.token)
  if (!tokenCheck.ok) {
    return { ok: false, status: 400, error: tokenCheck.error }
  }

  const rawRepo = typeof params.defaultRepo === "string" ? params.defaultRepo.trim() : ""
  if (rawRepo) {
    const repoCheck = validateRepoSlug(rawRepo)
    if (!repoCheck.ok) return { ok: false, status: 400, error: repoCheck.error }
  }

  let key32: Buffer
  try {
    key32 = deriveGithubSealKey(opts.env ?? process.env)
  } catch (err) {
    return { ok: false, status: 500, error: err instanceof Error ? err.message : "Encryption not configured" }
  }

  const verified = await verifyGithubTokenAgainstApi({
    token: tokenCheck.token,
    defaultRepo: rawRepo || null,
    fetchImpl: opts.fetchImpl,
  })
  if (!verified.ok) {
    return { ok: false, status: 422, error: verified.error }
  }

  const nowIso = new Date().toISOString()
  const sealed = sealGithubToken(tokenCheck.token, key32, params.workspaceId)

  // Retire any prior active connection on this workspace first (unique partial index).
  const { error: retireErr } = await admin
    .from("workspace_github_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso, encrypted_token: "" })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
  if (retireErr) {
    console.warn(redactGithubSecrets(`github connect retire failed: ${retireErr.message}`))
    return { ok: false, status: 500, error: "Could not save GitHub connection." }
  }

  const { data: inserted, error: insErr } = await admin
    .from("workspace_github_connections")
    .insert({
      workspace_id: params.workspaceId,
      owner_id: params.ownerId,
      github_login: verified.identity.login,
      default_repo: verified.identity.defaultRepo,
      token_prefix: tokenCheck.tokenPrefix,
      encrypted_token: sealed,
      scopes: verified.identity.scopes,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select("created_at")
    .single()

  if (insErr || !inserted) {
    console.warn(redactGithubSecrets(`github connect insert failed: ${insErr?.message ?? "no row"}`))
    return { ok: false, status: 500, error: "Could not save GitHub connection." }
  }

  return {
    ok: true,
    view: {
      connected: true,
      source: "workspace",
      githubLogin: verified.identity.login,
      defaultRepo: verified.identity.defaultRepo,
      tokenPrefix: tokenCheck.tokenPrefix,
      scopes: verified.identity.scopes,
      createdAt: (inserted as unknown as { created_at: string }).created_at,
    },
  }
}

export async function updateWorkspaceGithubRepo(
  admin: SupabaseClient,
  params: { workspaceId: string; defaultRepo: unknown },
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; view: GithubConnectionView } | { ok: false; status: number; error: string }> {
  const row = await loadActiveRow(admin, params.workspaceId)
  if (!row) {
    return { ok: false, status: 404, error: "Connect a workspace GitHub token first." }
  }

  const rawRepo = typeof params.defaultRepo === "string" ? params.defaultRepo.trim() : ""
  let normalizedRepo: string | null = null
  if (rawRepo) {
    const repoCheck = validateRepoSlug(rawRepo)
    if (!repoCheck.ok) return { ok: false, status: 400, error: repoCheck.error }
    normalizedRepo = repoCheck.repo

    let key32: Buffer
    let plainToken: string
    try {
      key32 = deriveGithubSealKey(opts.env ?? process.env)
      plainToken = unsealGithubToken(row.encrypted_token, key32, params.workspaceId)
    } catch {
      return { ok: false, status: 500, error: "Stored GitHub token could not be decrypted. Reconnect in Settings." }
    }

    const verified = await verifyGithubTokenAgainstApi({
      token: plainToken,
      defaultRepo: normalizedRepo,
      fetchImpl: opts.fetchImpl,
    })
    if (!verified.ok) return { ok: false, status: 422, error: verified.error }
    normalizedRepo = verified.identity.defaultRepo
  }

  const nowIso = new Date().toISOString()
  const { error } = await admin
    .from("workspace_github_connections")
    .update({ default_repo: normalizedRepo, updated_at: nowIso })
    .eq("id", row.id)

  if (error) {
    return { ok: false, status: 500, error: "Could not update default repository." }
  }

  return {
    ok: true,
    view: {
      connected: true,
      source: "workspace",
      githubLogin: row.github_login,
      defaultRepo: normalizedRepo,
      tokenPrefix: row.token_prefix,
      scopes: Array.isArray(row.scopes) ? row.scopes : [],
      createdAt: row.created_at,
    },
  }
}

export async function disconnectWorkspaceGithub(
  admin: SupabaseClient,
  params: { workspaceId: string },
): Promise<{ ok: boolean }> {
  const nowIso = new Date().toISOString()
  const { error } = await admin
    .from("workspace_github_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso, encrypted_token: "" })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
  return { ok: !error }
}

/**
 * Resolves the isolated GitHub token & default repository for a workspace run or approval:
 * - Active `workspace_github_connections` row (unsealed with workspace_id AAD) wins.
 * - Otherwise, ONLY the instance owner (`DOCK_OWNER_EMAIL`) may use `process.env.GITHUB_TOKEN`.
 * - All other workspaces get `token: null` (`source: "none"`).
 */
export async function resolveWorkspaceGithubRuntimeConfig(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    ownerId: string
    ownerEmailHint?: string | null
    isOwnerHint?: boolean
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<WorkspaceGithubRuntimeConfig> {
  const row = await loadActiveRow(admin, params.workspaceId)
  if (row && row.encrypted_token) {
    try {
      const key32 = deriveGithubSealKey(env)
      const decryptedToken = unsealGithubToken(row.encrypted_token, key32, params.workspaceId)
      return resolveEffectiveGithubConfig({
        workspaceConnection: {
          decryptedToken,
          defaultRepo: row.default_repo,
          githubLogin: row.github_login,
        },
      })
    } catch (err) {
      console.warn(
        redactGithubSecrets(
          `workspace github token unseal failed for ${params.workspaceId}: ${err instanceof Error ? err.message : "err"}`,
        ),
      )
      return { source: "none", token: null, defaultRepo: null, githubLogin: null }
    }
  }

  let ownerEmail = params.ownerEmailHint ?? null
  if (params.isOwnerHint === true) {
    ownerEmail = env.DOCK_OWNER_EMAIL ?? null
  } else if (params.isOwnerHint === undefined && !ownerEmail && env.DOCK_OWNER_EMAIL?.trim()) {
    ownerEmail = await lookupUserEmail(admin, params.ownerId)
  }

  return resolveEffectiveGithubConfig({
    workspaceConnection: null,
    ownerEmail,
    configuredOwnerEmail: env.DOCK_OWNER_EMAIL ?? null,
    envToken: env.GITHUB_TOKEN ?? env.GH_TOKEN ?? null,
  })
}
