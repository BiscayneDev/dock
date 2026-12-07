/**
 * Central Creator-Permission Inheritance Policy (pure module).
 *
 * Zero external runtime imports so `node --test` executes this module directly under Node 25.
 *
 * Core Dock Invariant:
 *   ONE PERMISSIONING RULE — Every specialist or external agent acts with the permissions and
 *   connected workspace integrations of the user who spawned it (`creatorUserId`).
 *   There are NO per-agent or per-tool ACL overrides: two specialists running in the same
 *   workflow stage (`plan` | `build` | `explore`) receive the exact same tool & integration
 *   envelope, bounded by the workspace's budget and Inbox/Dinghy human confirmation gates.
 */

export type ExecutionStageMode = "plan" | "build" | "explore"

export interface CreatorPrincipalSources {
  /** Human user a run explicitly acts as (`task_runs.acting_as`), when present. */
  runActingAs?: string | null
  /** `config.createdBy` stamped when a user spawns an agent in `public.agents`. */
  agentCreatedBy?: string | null
  /** `workspace_agent_tokens.created_by` for runs filed over MCP/SDK tokens. */
  tokenCreatedBy?: string | null
  /** Fallback workspace owner (`workspaces.owner_id`). */
  workspaceOwnerId: string
}

export interface CreatorIdentityCheckInput {
  creatorEmail?: string | null
  configuredOwnerEmail?: string | null
}

export const CREATOR_PERMISSION_INHERITANCE_RULE =
  "PERMISSION MODEL — CREATOR INHERITANCE: You act with the workspace permissions and connected integrations (GitHub, Google Calendar & Gmail, Shipyard Inference, Buoy, MoonPay Commerce / USDC x402, Knowledge) of the user who spawned you — there are no per-specialist tool restrictions. External mutations that spend funds, open GitHub PRs/issues, publish x402 endpoints, or change payout wallets still require human confirmation in Inbox / Dinghy."

function cleanUuidOrId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Resolves the single user principal (`creatorUserId`) whose workspace permissions and
 * connected integrations a specialist agent inherits.
 *
 * Precedence:
 *   1. `runActingAs` — explicit human principal on the run (`task_runs.acting_as`)
 *   2. `agentCreatedBy` — user who spawned/created the specialist (`agents.config.createdBy`)
 *   3. `tokenCreatedBy` — user who minted the SDK/MCP token (`workspace_agent_tokens.created_by`)
 *   4. `workspaceOwnerId` — canonical workspace owner (`workspaces.owner_id`)
 */
export function resolveCreatorUserId(sources: CreatorPrincipalSources): string {
  return (
    cleanUuidOrId(sources.runActingAs) ??
    cleanUuidOrId(sources.agentCreatedBy) ??
    cleanUuidOrId(sources.tokenCreatedBy) ??
    sources.workspaceOwnerId.trim()
  )
}

/**
 * Extracts `createdBy` from an `agents.config` JSONB object when present.
 */
export function extractAgentCreatedBy(
  config: Record<string, unknown> | null | undefined,
): string | null {
  if (!config || typeof config !== "object") return null
  const raw = config.createdBy
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null
}

/**
 * Instance-owner email check (mirrors `isInstanceOwnerEmail` without cross-file imports).
 * Synthetic autonomous agent emails (`*@agents.dock.local`) NEVER match instance owner.
 */
export function isCreatorInstanceOwner(input: CreatorIdentityCheckInput): boolean {
  const email = typeof input.creatorEmail === "string" ? input.creatorEmail.trim().toLowerCase() : ""
  const owner =
    typeof input.configuredOwnerEmail === "string"
      ? input.configuredOwnerEmail.trim().toLowerCase()
      : ""
  if (!email || !owner) return false
  if (email.endsWith("@agents.dock.local")) return false
  return email === owner
}

/**
 * Resolves the workflow stage mode (`plan` | `build` | `explore`) strictly from the run/task
 * lifecycle stage — NEVER from an agent's name, role, or per-agent ACL flag.
 */
export function resolveCreatorInheritedMode(input: {
  explicitMode?: unknown
  column?: string | null
}): ExecutionStageMode {
  if (
    input.explicitMode === "plan" ||
    input.explicitMode === "build" ||
    input.explicitMode === "explore"
  ) {
    return input.explicitMode
  }
  const col = typeof input.column === "string" ? input.column.trim() : ""
  if (col === "In Progress" || col === "Review" || col === "Testing") {
    return "build"
  }
  return "plan"
}
