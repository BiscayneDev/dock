// Pure instance-owner and beta-allowlist route policy (Option A).
// Zero external imports so `node --test` runs this module directly under Node 25.

export function isInstanceOwnerEmail(
  userEmail: string | null | undefined,
  configuredOwnerEmail: string | null | undefined,
): boolean {
  const u = typeof userEmail === "string" ? userEmail.trim().toLowerCase() : ""
  const o = typeof configuredOwnerEmail === "string" ? configuredOwnerEmail.trim().toLowerCase() : ""
  if (!u || !o) return false
  return u === o
}

/**
 * Surfaces and workspace-isolated API routes available to invited `beta_allowlist` accounts.
 * Single-owner local file/CLI fallbacks inside these routes are strictly gated on `ctx.isOwner`,
 * and admin invite-minting (`/api/invites`) remains owner-only (only `/api/invites/redeem` is allowed).
 */
export const BETA_ALLOWED_PREFIXES: readonly string[] = [
  // Primary 6 surfaces + onboarding + 1-tap Dinghy OAuth consent
  "/onboarding",
  "/connect/dinghy",
  "/connect/mcp-report",
  "/home",
  "/work",
  "/inbox",
  "/assistant",
  "/tinker",
  "/agents",
  "/knowledge",
  "/settings",
  // Legacy bookmark redirect pages (307 -> canonical surface)
  "/dashboard",
  "/tasks",
  "/projects",
  "/activity",
  "/alerts",
  "/conversations",
  "/messages",
  "/memory",
  "/skills",
  "/docs",
  "/intel",
  "/calendar",
  "/company",
  "/treasury",
  "/costs",
  "/schedules",
  "/shipwright",
  "/chat",
  "/setup",
  // Workspace-isolated APIs (Supabase RLS + owner-gated file fallbacks)
  "/api/onboarding",
  "/api/workspace",
  "/api/ventures",
  "/api/invites/redeem",
  "/api/swarm",
  "/api/briefs",
  "/api/inbox",
  "/api/decisions",
  "/api/approvals",
  "/api/knowledge",
  "/api/agents",
  "/api/agent-tokens",
  "/api/mcp-oauth/consent",
  "/api/conversations",
  "/api/chat/stream",
  "/api/tasks",
  "/api/projects",
  "/api/schedules",
  "/api/settings/status",
  "/api/setup/status",
  "/api/listeners",
  "/api/devices",
  "/api/connect/shipyard",
  "/api/connect/google",
  "/api/connect/github",
  "/api/connect/commerce",
  "/api/connect/readiness",
  "/api/pnl",
  "/api/runs",
  "/api/connector/setup",
  "/api/models",
  "/api/audit",
  "/api/ledger",
  "/api/notify/recent",
  "/api/notify/stream",
  "/api/paybox",
] as const

const OWNER_ONLY_API_PREFIXES: readonly string[] = [
  "/api/invites", // except /api/invites/redeem checked explicitly below
  "/api/company",
  "/api/treasury",
  "/api/intel",
  "/api/calendar",
  "/api/shipwright",
] as const

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function isBetaPathAllowed(pathname: string): boolean {
  if (typeof pathname !== "string" || !pathname.startsWith("/")) return false
  if (pathname === "/api/invites/redeem" || pathname.startsWith("/api/invites/redeem/")) {
    return true
  }
  if (OWNER_ONLY_API_PREFIXES.some((p) => matchesPrefix(pathname, p))) {
    return false
  }
  return BETA_ALLOWED_PREFIXES.some((p) => matchesPrefix(pathname, p))
}
