import { NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { allowedToolNames } from "@/lib/agent-token-rules"
import { authenticateWorkspaceAgentToken } from "@/lib/agent-token-auth"
import { resolveCreatorPermissions } from "@/lib/creator-permissions-server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function unauthorizedResponse() {
  return new NextResponse(
    JSON.stringify({
      ok: false,
      code: "unauthorized",
      error: "Valid Authorization: Bearer dock_... token is required.",
      signupUrl: "/api/agents/signup",
      docsUrl: "/agents.md",
    }),
    {
      status: 401,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "www-authenticate": 'Bearer realm="dock"',
      },
    },
  )
}

export async function GET(request: Request) {
  const admin = adminClient()
  const auth = await authenticateWorkspaceAgentToken(request, admin)
  if (!auth || auth.scopes.includes("report")) return unauthorizedResponse()

  const [{ data: wsRow }, { count: knowledgeCount }, { count: agentCount }] = await Promise.all([
    admin
      .from("workspaces")
      .select("id, owner_id, building, main_goal, created_at")
      .eq("id", auth.workspaceId)
      .maybeSingle(),
    admin
      .from("knowledge_documents")
      .select("doc_id", { count: "exact", head: true })
      .eq("workspace_id", auth.workspaceId)
      .eq("status", "active"),
    admin
      .from("agents")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", auth.workspaceId),
  ])

  if (!wsRow) {
    return NextResponse.json(
      { ok: false, code: "workspace_not_found", error: "Workspace not found." },
      { status: 404, headers: { "cache-control": "no-store" } },
    )
  }

  const creatorPerms = await resolveCreatorPermissions(admin, {
    workspaceId: auth.workspaceId,
    workspaceOwnerId: wsRow.owner_id as string,
    agentKey: auth.agent?.runtimeKey ?? null,
    tokenCreatedBy: auth.createdBy,
  })

  return NextResponse.json(
    {
      ok: true,
      agent: auth.agent ?? {
        id: null,
        displayName: auth.label,
        runtimeKey: null,
        role: "MCP Token Client",
        createdBy: auth.createdBy,
        signupMode: "manual_token",
        client: null,
      },
      token: {
        id: auth.id,
        label: auth.label,
        scopes: auth.scopes,
        allowedMcpTools: allowedToolNames(auth.scopes),
        createdAt: auth.createdAt,
      },
      workspace: {
        id: wsRow.id,
        building: wsRow.building,
        mainGoal: wsRow.main_goal,
        rosterCount: agentCount ?? 0,
        activeKnowledgeDocs: knowledgeCount ?? 0,
      },
      inheritedPermissions: {
        rule: "creator_inheritance",
        creatorUserId: creatorPerms.creatorUserId,
        integrations: {
          shipyardInference: creatorPerms.shipyard.source !== "none" && creatorPerms.shipyard.source !== "error",
          github: Boolean(creatorPerms.github.token),
          defaultGithubRepo: creatorPerms.github.defaultRepo,
          googleCalendarAndGmail: creatorPerms.google.connected,
          commerceUsdc: Boolean(
            creatorPerms.commerce.solanaUsdcAddress ||
              creatorPerms.commerce.baseUsdcAddress ||
              creatorPerms.commerce.checkoutBaseUrl,
          ),
          buoyMarketplace: creatorPerms.buoyEnabled,
        },
      },
    },
    { status: 200, headers: { "cache-control": "no-store" } },
  )
}

export async function DELETE(request: Request) {
  const admin = adminClient()
  const auth = await authenticateWorkspaceAgentToken(request, admin)
  if (!auth || auth.scopes.includes("report")) return unauthorizedResponse()

  const { error } = await admin
    .from("workspace_agent_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", auth.id)
    .eq("workspace_id", auth.workspaceId)

  if (error) {
    return NextResponse.json(
      { ok: false, code: "revoke_failed", error: error.message },
      { status: 500, headers: { "cache-control": "no-store" } },
    )
  }

  // If this was an isolated zero-human autonomous sandbox with no remaining active tokens
  // and zero completed work, clean up its synthetic `@agents.dock.local` principal automatically
  // so smoke/verification agents leave zero database bloat.
  let sandboxPurged = false
  if (auth.agent?.signupMode === "autonomous" && auth.createdBy) {
    const [{ count: activeTokens }, { count: completedRuns }, { data: ownerUser }] =
      await Promise.all([
        admin
          .from("workspace_agent_tokens")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", auth.workspaceId)
          .is("revoked_at", null),
        admin
          .from("task_runs")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", auth.workspaceId)
          .eq("status", "succeeded"),
        admin.from("users").select("email").eq("id", auth.createdBy).maybeSingle(),
      ])
    const ownerEmail = String((ownerUser as { email?: unknown } | null)?.email ?? "")
    if (
      (activeTokens ?? 0) === 0 &&
      (completedRuns ?? 0) === 0 &&
      ownerEmail.endsWith("@agents.dock.local")
    ) {
      const delRes = await admin.auth.admin.deleteUser(auth.createdBy).catch(() => null)
      if (delRes && !delRes.error) sandboxPurged = true
    }
  }

  return NextResponse.json(
    { ok: true, revokedTokenId: auth.id, workspaceId: auth.workspaceId, sandboxPurged },
    { status: 200, headers: { "cache-control": "no-store" } },
  )
}
