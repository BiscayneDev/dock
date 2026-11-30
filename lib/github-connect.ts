// Per-workspace GitHub connection crypto, token/repo validation, live GitHub API
// verification, and strict multi-tenant token isolation rules.
// Zero `@/` aliases so `node --test` runs this module directly under Node 25.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { validateRepoSlug } from "./github-proposals.ts"
import { isInstanceOwnerEmail } from "./owner-gate.ts"

const TOKEN_CHAR_RE = /^[A-Za-z0-9_.-]{20,255}$/
const GITHUB_API_BASE = "https://api.github.com"
const GITHUB_VERIFY_TIMEOUT_MS = 10_000

export interface VerifiedGithubIdentity {
  login: string
  scopes: string[]
  defaultRepo: string | null
  repoPushAccess: boolean | null
}

export interface WorkspaceGithubRuntimeConfig {
  source: "workspace" | "instance_env" | "none"
  token: string | null
  defaultRepo: string | null
  githubLogin: string | null
}

export function deriveGithubSealKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw =
    env.GITHUB_CONNECT_ENC_KEY?.trim() ||
    env.SHIPYARD_CONNECT_ENC_KEY?.trim() ||
    env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ""
  if (raw.length < 16) {
    throw new Error("Encryption secret not configured (set GITHUB_CONNECT_ENC_KEY or SUPABASE_SERVICE_ROLE_KEY)")
  }
  return createHash("sha256").update(`dock:github-connect:v1:${raw}`, "utf8").digest()
}

/**
 * Seals a GitHub token with AES-256-GCM, binding `workspaceId` as AAD so ciphertext
 * copied across workspaces fails authentication immediately.
 */
export function sealGithubToken(plainToken: string, key32: Buffer, workspaceId: string): string {
  if (key32.length !== 32) throw new Error("sealGithubToken requires a 32-byte key")
  if (!workspaceId.trim()) throw new Error("workspaceId is required for AAD binding")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key32, iv)
  cipher.setAAD(Buffer.from(`dock:ws:${workspaceId.trim().toLowerCase()}`, "utf8"))
  const ct = Buffer.concat([cipher.update(plainToken, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return ["ghv1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".")
}

export function unsealGithubToken(blob: string, key32: Buffer, workspaceId: string): string {
  if (key32.length !== 32) throw new Error("unsealGithubToken requires a 32-byte key")
  const parts = typeof blob === "string" ? blob.split(".") : []
  if (parts.length !== 4 || parts[0] !== "ghv1" || !parts[1] || !parts[2] || !parts[3]) {
    throw new Error("Unrecognized GitHub token ciphertext")
  }
  const [, ivB64, tagB64, ctB64] = parts
  const decipher = createDecipheriv("aes-256-gcm", key32, Buffer.from(ivB64, "base64url"))
  decipher.setAAD(Buffer.from(`dock:ws:${workspaceId.trim().toLowerCase()}`, "utf8"))
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"))
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8")
}

export function validateGithubPersonalToken(
  raw: unknown,
): { ok: true; token: string; tokenPrefix: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "GitHub token is required." }
  }
  const trimmed = raw.trim()
  if (!TOKEN_CHAR_RE.test(trimmed)) {
    return {
      ok: false,
      error: "Enter a valid GitHub Personal Access Token (e.g. github_pat_... or ghp_..., 20–255 chars).",
    }
  }
  return {
    ok: true,
    token: trimmed,
    tokenPrefix: maskGithubTokenPrefix(trimmed),
  }
}

export function maskGithubTokenPrefix(token: string): string {
  const t = token.trim()
  if (t.length <= 10) return "gh…masked"
  const head = t.startsWith("github_pat_") ? "github_pat_" : t.slice(0, 6)
  const tail = t.slice(-4)
  return `${head}…${tail}`.slice(0, 24)
}

export function redactGithubSecrets(text: string): string {
  return text
    .replace(/\b(github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+)\b/g, "[redacted-gh-token]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
}

/**
 * Multi-tenant isolation rule:
 * 1. A workspace's own active `workspace_github_connections` row always wins.
 * 2. If none is connected, ONLY the instance owner (`isInstanceOwnerEmail === true`) may use
 *    `process.env.GITHUB_TOKEN` / `GH_TOKEN`.
 * 3. External / beta workspaces with no connection receive `token: null` (`source: "none"`) —
 *    zero cross-tenant leakage of platform environment credentials.
 */
export function resolveEffectiveGithubConfig(input: {
  workspaceConnection?: {
    decryptedToken: string
    defaultRepo: string | null
    githubLogin: string | null
  } | null
  ownerEmail?: string | null
  configuredOwnerEmail?: string | null
  envToken?: string | null
}): WorkspaceGithubRuntimeConfig {
  if (input.workspaceConnection && input.workspaceConnection.decryptedToken.trim()) {
    return {
      source: "workspace",
      token: input.workspaceConnection.decryptedToken.trim(),
      defaultRepo: input.workspaceConnection.defaultRepo ?? null,
      githubLogin: input.workspaceConnection.githubLogin ?? null,
    }
  }

  const isOwner = isInstanceOwnerEmail(input.ownerEmail, input.configuredOwnerEmail)
  const envTok = typeof input.envToken === "string" ? input.envToken.trim() : ""
  if (isOwner && envTok) {
    return {
      source: "instance_env",
      token: envTok,
      defaultRepo: null,
      githubLogin: null,
    }
  }

  return {
    source: "none",
    token: null,
    defaultRepo: null,
    githubLogin: null,
  }
}

export async function verifyGithubTokenAgainstApi(params: {
  token: string
  defaultRepo?: string | null
  fetchImpl?: typeof fetch
}): Promise<{ ok: true; identity: VerifiedGithubIdentity } | { ok: false; error: string }> {
  const fetchFn = params.fetchImpl ?? fetch
  let normalizedRepo: string | null = null
  if (typeof params.defaultRepo === "string" && params.defaultRepo.trim()) {
    const repoCheck = validateRepoSlug(params.defaultRepo)
    if (!repoCheck.ok) return repoCheck
    normalizedRepo = repoCheck.repo
  }

  const headers = {
    Authorization: `Bearer ${params.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Dock-Agent-Harness/1.0",
  }

  try {
    const userRes = await fetchFn(`${GITHUB_API_BASE}/user`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(GITHUB_VERIFY_TIMEOUT_MS),
    })
    if (!userRes.ok) {
      return {
        ok: false,
        error:
          userRes.status === 401
            ? "GitHub rejected that token (401 Unauthorized). Check that it has not expired."
            : `GitHub verification failed (HTTP ${userRes.status}).`,
      }
    }
    const userData = (await userRes.json().catch(() => ({}))) as { login?: unknown }
    const login = typeof userData.login === "string" ? userData.login.trim() : ""
    if (!login) {
      return { ok: false, error: "GitHub did not return an account login for this token." }
    }

    const rawScopes = userRes.headers.get("x-oauth-scopes") ?? ""
    const scopes = rawScopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 16)

    let repoPushAccess: boolean | null = null
    if (normalizedRepo) {
      const repoRes = await fetchFn(`${GITHUB_API_BASE}/repos/${normalizedRepo}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(GITHUB_VERIFY_TIMEOUT_MS),
      })
      if (!repoRes.ok) {
        return {
          ok: false,
          error:
            repoRes.status === 404
              ? `Token for @${login} cannot access '${normalizedRepo}' (404). Grant Contents & Pull Requests access to that repository.`
              : `Could not verify repository '${normalizedRepo}' (HTTP ${repoRes.status}).`,
        }
      }
      const repoJson = (await repoRes.json().catch(() => ({}))) as {
        full_name?: unknown
        permissions?: { push?: unknown }
      }
      if (typeof repoJson.full_name === "string" && repoJson.full_name.includes("/")) {
        normalizedRepo = repoJson.full_name
      }
      if (typeof repoJson.permissions?.push === "boolean") {
        repoPushAccess = repoJson.permissions.push
      }
    }

    return {
      ok: true,
      identity: {
        login,
        scopes,
        defaultRepo: normalizedRepo,
        repoPushAccess,
      },
    }
  } catch (err) {
    return {
      ok: false,
      error: redactGithubSecrets(err instanceof Error ? err.message : "Could not reach GitHub API"),
    }
  }
}
