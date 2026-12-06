// Server-only: Per-workspace Google Workspace (Google Calendar + Gmail) OAuth
// connection orchestration, automatic access-token refresh, and live Calendar/Gmail REST helpers.
// Stores AES-256-GCM ciphertext (`gglv1.*`, AAD-bound to workspace_id) in
// `public.workspace_google_connections`. Never returns plaintext tokens to clients.

import type { SupabaseClient } from "@supabase/supabase-js"
import {
  deriveIntegrationSealKey,
  resolveDinghyBrokerOrigin,
  sealWorkspaceSecret,
  unsealWorkspaceSecret,
} from "./oauth-pkce.ts"

export interface GoogleConnectionView {
  connected: boolean
  googleEmail: string | null
  scopes: string[]
  expiresAt: string | null
  createdAt: string | null
}

interface SealedGoogleTokens {
  accessToken: string
  refreshToken: string | null
  refreshTicket: string | null
  expiresAt: string | null
}

interface StoredGoogleRow {
  id: string
  workspace_id: string
  owner_id: string
  google_email: string
  encrypted_tokens: string
  scopes: string[] | null
  expires_at: string | null
  created_at: string
}

async function loadActiveGoogleRow(admin: SupabaseClient, workspaceId: string): Promise<StoredGoogleRow | null> {
  const { data, error } = await admin
    .from("workspace_google_connections")
    .select("id, workspace_id, owner_id, google_email, encrypted_tokens, scopes, expires_at, created_at")
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
    .maybeSingle()
  if (error || !data) return null
  return data as unknown as StoredGoogleRow
}

export async function getGoogleConnectionView(
  admin: SupabaseClient,
  params: { workspaceId: string },
): Promise<GoogleConnectionView> {
  const row = await loadActiveGoogleRow(admin, params.workspaceId)
  if (!row) {
    return {
      connected: false,
      googleEmail: null,
      scopes: [],
      expiresAt: null,
      createdAt: null,
    }
  }
  return {
    connected: true,
    googleEmail: row.google_email,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }
}

export async function recordGrantJtiOnce(
  admin: SupabaseClient,
  params: { jti: string; provider: "google" | "github"; workspaceId: string },
): Promise<boolean> {
  const { error } = await admin.from("oauth_grant_redemptions").insert({
    jti: params.jti,
    provider: params.provider,
    workspace_id: params.workspaceId,
  })
  return !error
}

export async function connectWorkspaceGoogle(
  admin: SupabaseClient,
  params: {
    workspaceId: string
    ownerId: string
    googleEmail: string
    accessToken: string
    refreshToken: string | null
    refreshTicket: string | null
    expiresAt: string | null
    scopes: string[]
    grantJti?: string | null
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; view: GoogleConnectionView } | { ok: false; error: string; status: number }> {
  if (params.grantJti) {
    const fresh = await recordGrantJtiOnce(admin, {
      jti: params.grantJti,
      provider: "google",
      workspaceId: params.workspaceId,
    })
    if (!fresh) {
      return { ok: false, error: "OAuth grant already redeemed", status: 409 }
    }
  }

  let encrypted: string
  try {
    const key32 = deriveIntegrationSealKey("google", env)
    const payload: SealedGoogleTokens = {
      accessToken: params.accessToken,
      refreshToken: params.refreshToken,
      refreshTicket: params.refreshTicket,
      expiresAt: params.expiresAt,
    }
    encrypted = sealWorkspaceSecret("gglv1", JSON.stringify(payload), key32, params.workspaceId)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Encryption configuration error",
      status: 500,
    }
  }

  const nowIso = new Date().toISOString()
  await admin
    .from("workspace_google_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)

  const { data: inserted, error: insErr } = await admin
    .from("workspace_google_connections")
    .insert({
      workspace_id: params.workspaceId,
      owner_id: params.ownerId,
      google_email: params.googleEmail.trim().toLowerCase(),
      encrypted_tokens: encrypted,
      scopes: params.scopes,
      expires_at: params.expiresAt,
    })
    .select("created_at")
    .single()

  if (insErr || !inserted) {
    return { ok: false, error: "Could not save Google Workspace connection", status: 500 }
  }

  return {
    ok: true,
    view: {
      connected: true,
      googleEmail: params.googleEmail.trim().toLowerCase(),
      scopes: params.scopes,
      expiresAt: params.expiresAt,
      createdAt: (inserted as { created_at: string }).created_at,
    },
  }
}

export async function disconnectWorkspaceGoogle(
  admin: SupabaseClient,
  params: { workspaceId: string },
): Promise<{ ok: boolean }> {
  const nowIso = new Date().toISOString()
  const { error } = await admin
    .from("workspace_google_connections")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("workspace_id", params.workspaceId)
    .is("revoked_at", null)
  return { ok: !error }
}

/**
 * Resolves a valid Google OAuth access token for `workspaceId`, automatically
 * refreshing via the sealed Dinghy broker `refreshTicket` when within 5 minutes of expiry.
 */
export async function resolveWorkspaceGoogleAccessToken(
  admin: SupabaseClient,
  params: { workspaceId: string },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; googleEmail: string; scopes: string[] } | null> {
  const row = await loadActiveGoogleRow(admin, params.workspaceId)
  if (!row) return null

  const key32 = deriveIntegrationSealKey("google", env)
  let tokens: SealedGoogleTokens
  try {
    tokens = JSON.parse(
      unsealWorkspaceSecret("gglv1", row.encrypted_tokens, key32, params.workspaceId),
    ) as SealedGoogleTokens
  } catch {
    return null
  }

  const expiresMs = tokens.expiresAt ? Date.parse(tokens.expiresAt) : null
  const needsRefresh = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs - Date.now() < 5 * 60_000

  if (needsRefresh && tokens.refreshTicket) {
    try {
      const brokerOrigin = resolveDinghyBrokerOrigin(env)
      const res = await fetchImpl(`${brokerOrigin}/api/oauth/dock/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ refreshTicket: tokens.refreshTicket }),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const refreshed = (await res.json()) as {
          accessToken?: string
          expiresAt?: string | null
          refreshTicket?: string | null
        }
        if (refreshed.accessToken) {
          tokens = {
            accessToken: refreshed.accessToken,
            refreshToken: tokens.refreshToken,
            refreshTicket: refreshed.refreshTicket ?? tokens.refreshTicket,
            expiresAt: refreshed.expiresAt ?? null,
          }
          const resealed = sealWorkspaceSecret("gglv1", JSON.stringify(tokens), key32, params.workspaceId)
          await admin
            .from("workspace_google_connections")
            .update({
              encrypted_tokens: resealed,
              expires_at: tokens.expiresAt,
              updated_at: new Date().toISOString(),
            })
            .eq("id", row.id)
        }
      }
    } catch {
      // Fall through to current token; Google API surfaces 401 cleanly if revoked
    }
  }

  return {
    accessToken: tokens.accessToken,
    googleEmail: row.google_email,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
  }
}

export async function listGoogleCalendarEvents(
  accessToken: string,
  opts?: { daysAhead?: number; maxResults?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<
  Array<{
    id: string
    summary: string
    start: string | null
    end: string | null
    htmlLink: string | null
    location: string | null
  }>
> {
  const days = Math.max(1, Math.min(30, opts?.daysAhead ?? 7))
  const max = Math.max(1, Math.min(20, opts?.maxResults ?? 10))
  const now = new Date()
  const maxDate = new Date(now.getTime() + days * 86_400_000)

  const u = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events")
  u.searchParams.set("singleEvents", "true")
  u.searchParams.set("orderBy", "startTime")
  u.searchParams.set("timeMin", now.toISOString())
  u.searchParams.set("timeMax", maxDate.toISOString())
  u.searchParams.set("maxResults", String(max))

  const res = await fetchImpl(u.toString(), {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Google Calendar API returned HTTP ${res.status}`)
  }
  const body = (await res.json()) as {
    items?: Array<{
      id?: string
      summary?: string
      start?: { dateTime?: string; date?: string }
      end?: { dateTime?: string; date?: string }
      htmlLink?: string
      location?: string
    }>
  }
  return (body.items ?? []).map((ev) => ({
    id: ev.id ?? "",
    summary: ev.summary ?? "(No title)",
    start: ev.start?.dateTime ?? ev.start?.date ?? null,
    end: ev.end?.dateTime ?? ev.end?.date ?? null,
    htmlLink: ev.htmlLink ?? null,
    location: ev.location ?? null,
  }))
}

export async function searchGmailMessages(
  accessToken: string,
  opts?: { query?: string; maxResults?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<
  Array<{
    id: string
    subject: string
    from: string
    date: string
    snippet: string
  }>
> {
  const max = Math.max(1, Math.min(10, opts?.maxResults ?? 5))
  const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages")
  listUrl.searchParams.set("maxResults", String(max))
  if (opts?.query?.trim()) {
    listUrl.searchParams.set("q", opts.query.trim())
  }

  const listRes = await fetchImpl(listUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  })
  if (!listRes.ok) {
    throw new Error(`Gmail API returned HTTP ${listRes.status}`)
  }
  const listJson = (await listRes.json()) as { messages?: Array<{ id?: string }> }
  const ids = (listJson.messages ?? []).map((m) => m.id).filter((id): id is string => Boolean(id))

  const details = await Promise.all(
    ids.map(async (id) => {
      const mUrl = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`)
      mUrl.searchParams.set("format", "metadata")
      for (const h of ["Subject", "From", "Date"]) {
        mUrl.searchParams.append("metadataHeaders", h)
      }
      const r = await fetchImpl(mUrl.toString(), {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      })
      if (!r.ok) return null
      const j = (await r.json()) as {
        snippet?: string
        payload?: { headers?: Array<{ name?: string; value?: string }> }
      }
      const hdr = (name: string) =>
        j.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? ""
      return {
        id,
        subject: hdr("Subject") || "(No subject)",
        from: hdr("From"),
        date: hdr("Date"),
        snippet: j.snippet ?? "",
      }
    }),
  )

  return details.filter((d): d is NonNullable<typeof d> => d !== null)
}
