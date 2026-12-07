import type { SupabaseClient } from "@supabase/supabase-js"
import {
  extractAgentCreatedBy,
  isCreatorInstanceOwner,
  resolveCreatorUserId,
} from "@/lib/creator-permissions"
import { resolveRuntimeShipyardKey } from "@/lib/shipyard-connect-server"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import {
  listGoogleCalendarEvents,
  resolveWorkspaceGoogleAccessToken,
  searchGmailMessages,
} from "@/lib/google-connect-server"
import { loadActiveCommerceRow } from "@/lib/commerce-rail-server"
import { deriveWorkspaceCommerceSlug } from "@/lib/commerce-rail"

export type RuntimeKeyResolution = Awaited<ReturnType<typeof resolveRuntimeShipyardKey>>
export type WorkspaceGithubRuntimeConfig = Awaited<
  ReturnType<typeof resolveWorkspaceGithubRuntimeConfig>
>
export type CommerceConnectionRow = NonNullable<
  Awaited<ReturnType<typeof loadActiveCommerceRow>>
>

export interface CreatorGoogleRuntime {
  connected: boolean
  googleEmail: string | null
  listCalendarEvents: (opts?: { daysAhead?: number; maxResults?: number }) => Promise<unknown>
  searchGmail: (opts?: { query?: string; maxResults?: number }) => Promise<unknown>
}

export interface CreatorPermissionEnvelope {
  workspaceId: string
  creatorUserId: string
  creatorEmail: string | null
  isInstanceOwner: boolean
  shipyard: RuntimeKeyResolution
  github: WorkspaceGithubRuntimeConfig
  google: CreatorGoogleRuntime
  commerce: {
    workspaceSlug: string
    solanaUsdcAddress: string | null
    baseUsdcAddress: string | null
    checkoutBaseUrl: string | null
    row: CommerceConnectionRow | null
  }
  buoyEnabled: boolean
}

/**
 * Central resolver for Item 2 ("A specialist agent acts with the permissions of the user
 * who spawned it — enforced centrally, not per-surface checks").
 *
 * Used across `lib/worker.ts`, `lib/chief-chat-tools.ts`, and `/api/agents/me` so Chief,
 * swarm specialists, and external SDK/MCP agents inherit the exact same workspace
 * capabilities from their creator.
 */
export async function resolveCreatorPermissions(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    workspaceOwnerId: string
    runActingAs?: string | null
    agentKey?: string | null
    tokenCreatedBy?: string | null
    creatorEmailHint?: string | null
    isOwnerHint?: boolean
  },
): Promise<CreatorPermissionEnvelope> {
  let agentCreatedBy: string | null = null
  if (input.agentKey) {
    const { data: agentRow } = await admin
      .from("agents")
      .select("config")
      .eq("workspace_id", input.workspaceId)
      .eq("runtime_agent", input.agentKey)
      .maybeSingle()
    const rawConfig = (agentRow as { config?: Record<string, unknown> | null } | null)?.config
    agentCreatedBy = extractAgentCreatedBy(rawConfig)
  }

  const creatorUserId = resolveCreatorUserId({
    runActingAs: input.runActingAs,
    agentCreatedBy,
    tokenCreatedBy: input.tokenCreatedBy,
    workspaceOwnerId: input.workspaceOwnerId,
  })

  let creatorEmail = input.creatorEmailHint ?? null
  if (!creatorEmail && creatorUserId) {
    const { data: userRow } = await admin
      .from("users")
      .select("email")
      .eq("id", creatorUserId)
      .maybeSingle()
    creatorEmail = ((userRow as { email?: string | null } | null)?.email ?? null)
    if (!creatorEmail) {
      const authLookup = await admin.auth.admin.getUserById(creatorUserId).catch(() => null)
      creatorEmail = authLookup?.data?.user?.email ?? null
    }
  }

  const isInstanceOwner =
    input.isOwnerHint !== undefined
      ? Boolean(input.isOwnerHint) &&
        !(creatorEmail ?? "").trim().toLowerCase().endsWith("@agents.dock.local")
      : isCreatorInstanceOwner({
          creatorEmail,
          configuredOwnerEmail: process.env.DOCK_OWNER_EMAIL ?? null,
        })

  const [shipyard, github, googleAuth, commerceRow] = await Promise.all([
    resolveRuntimeShipyardKey(admin, {
      workspaceId: input.workspaceId,
      ownerId: creatorUserId,
      isOwnerHint: isInstanceOwner,
    }).catch((): RuntimeKeyResolution => ({ source: "none" })),
    resolveWorkspaceGithubRuntimeConfig(admin, {
      workspaceId: input.workspaceId,
      ownerId: creatorUserId,
      isOwnerHint: isInstanceOwner,
    }),
    resolveWorkspaceGoogleAccessToken(admin, {
      workspaceId: input.workspaceId,
    }).catch(() => null),
    loadActiveCommerceRow(admin, input.workspaceId).catch(() => null),
  ])

  const google: CreatorGoogleRuntime = {
    connected: Boolean(googleAuth?.accessToken),
    googleEmail: googleAuth?.googleEmail ?? null,
    listCalendarEvents: async (opts) => {
      const fresh =
        googleAuth ??
        (await resolveWorkspaceGoogleAccessToken(admin, { workspaceId: input.workspaceId }))
      if (!fresh) {
        return {
          ok: false,
          connected: false,
          connectUrl: "/api/connect/google/start?returnTo=/settings",
          message:
            "Google Calendar is not connected in this workspace yet. Connect Google in Settings -> Connections.",
        }
      }
      const events = await listGoogleCalendarEvents(fresh.accessToken, opts)
      return { ok: true, googleEmail: fresh.googleEmail, count: events.length, events }
    },
    searchGmail: async (opts) => {
      const fresh =
        googleAuth ??
        (await resolveWorkspaceGoogleAccessToken(admin, { workspaceId: input.workspaceId }))
      if (!fresh) {
        return {
          ok: false,
          connected: false,
          connectUrl: "/api/connect/google/start?returnTo=/settings",
          message:
            "Gmail is not connected in this workspace yet. Connect Google in Settings -> Connections.",
        }
      }
      const messages = await searchGmailMessages(fresh.accessToken, opts)
      return { ok: true, googleEmail: fresh.googleEmail, count: messages.length, messages }
    },
  }

  return {
    workspaceId: input.workspaceId,
    creatorUserId,
    creatorEmail,
    isInstanceOwner,
    shipyard,
    github,
    google,
    commerce: commerceRow
      ? {
          workspaceSlug: commerceRow.workspace_slug,
          solanaUsdcAddress: commerceRow.solana_usdc_address,
          baseUsdcAddress: commerceRow.base_usdc_address,
          checkoutBaseUrl: commerceRow.commerce_checkout_base_url,
          row: commerceRow,
        }
      : {
          workspaceSlug: deriveWorkspaceCommerceSlug(input.workspaceId),
          solanaUsdcAddress: null,
          baseUsdcAddress: null,
          checkoutBaseUrl: null,
          row: null,
        },
    buoyEnabled: true,
  }
}
