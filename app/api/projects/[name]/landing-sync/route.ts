import { NextResponse } from "next/server"
import { assistantContext, type AssistantContext } from "@/lib/assistant-store"
import { createBriefs, ensureCentralConversation } from "@/lib/briefs-store"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import {
  DEFAULT_LANDING_TARGET_PATH,
  parseLandingBindingFromMemory,
  serializeLandingBindingToMemory,
  validateLandingBinding,
  type LandingBinding,
} from "@/lib/landing-sync"
import { composeLaunchSwarmBrief } from "@/lib/launch-swarm"
import { adminClient, loadWorkspaceState, type WorkspaceState } from "@/lib/tenancy"

export const dynamic = "force-dynamic"

const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/

interface MatchedProjectContext {
  ctx: AssistantContext
  state: WorkspaceState
  projectName: string
  project: { id: string; name: string; goal: string } | null
}

function decodeProjectName(rawName: string): string {
  try {
    return decodeURIComponent(rawName).trim()
  } catch {
    return rawName.trim()
  }
}

async function resolveProjectContext(
  rawName: string,
): Promise<MatchedProjectContext | { error: NextResponse }> {
  const ctx = await assistantContext()
  if (!ctx) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) }
  }

  const projectName = decodeProjectName(rawName)
  if (!projectName) {
    return { error: NextResponse.json({ error: "Project name is required" }, { status: 400 }) }
  }

  const state = await loadWorkspaceState(ctx.supabase, ctx.workspaceId)
  const lowered = projectName.toLowerCase()
  const matched = state.projects.find((p) => p.name.trim().toLowerCase() === lowered) ?? null

  return {
    ctx,
    state,
    projectName,
    project: matched,
  }
}

async function loadSavedBinding(
  ctx: AssistantContext,
  projectId: string,
): Promise<LandingBinding | null> {
  const { data: rows, error } = await ctx.supabase
    .from("memory_items")
    .select("id, content, updated_at")
    .eq("workspace_id", ctx.workspaceId)
    .eq("project_id", projectId)
    .like("content", "[landing:v1]%")
    .order("updated_at", { ascending: false })
    .limit(5)

  if (!error) {
    return parseLandingBindingFromMemory((rows ?? []) as ReadonlyArray<{ content?: unknown }>)
  }

  // Fallback for schemas where memory_items only carries created_at (migration 0009).
  const { data: fallbackRows } = await ctx.supabase
    .from("memory_items")
    .select("id, content, created_at")
    .eq("workspace_id", ctx.workspaceId)
    .eq("project_id", projectId)
    .like("content", "[landing:v1]%")
    .order("created_at", { ascending: false })
    .limit(5)

  return parseLandingBindingFromMemory((fallbackRows ?? []) as ReadonlyArray<{ content?: unknown }>)
}

async function upsertProjectLandingBinding(
  ctx: AssistantContext,
  projectId: string,
  binding: LandingBinding,
): Promise<void> {
  const content = serializeLandingBindingToMemory(binding)
  const now = new Date().toISOString()

  const { data: existingRows, error: findErr } = await ctx.supabase
    .from("memory_items")
    .select("id")
    .eq("workspace_id", ctx.workspaceId)
    .eq("project_id", projectId)
    .like("content", "[landing:v1]%")
    .limit(5)

  if (findErr) {
    throw new Error(`memory_items lookup: ${findErr.message}`)
  }

  const existing = (existingRows ?? []) as Array<{ id: string }>
  if (existing.length > 0) {
    const primaryId = existing[0].id
    const { error: updErr } = await ctx.supabase
      .from("memory_items")
      .update({ content, updated_at: now })
      .eq("id", primaryId)
      .eq("workspace_id", ctx.workspaceId)
      .eq("project_id", projectId)

    if (updErr) {
      // Fallback if updated_at column does not exist on memory_items.
      const { error: retryErr } = await ctx.supabase
        .from("memory_items")
        .update({ content })
        .eq("id", primaryId)
        .eq("workspace_id", ctx.workspaceId)
        .eq("project_id", projectId)
      if (retryErr) {
        throw new Error(`memory_items update: ${retryErr.message}`)
      }
    }
    return
  }

  const { error: insErr } = await ctx.supabase.from("memory_items").insert({
    workspace_id: ctx.workspaceId,
    owner_id: ctx.userId,
    project_id: projectId,
    scope: "project",
    type: "fact",
    content,
  })
  if (insErr) {
    throw new Error(`memory_items insert: ${insErr.message}`)
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  try {
    const { name: rawName } = await params
    const resolved = await resolveProjectContext(rawName)
    if ("error" in resolved) return resolved.error
    const { ctx, projectName, project } = resolved

    let ghCfg: Awaited<ReturnType<typeof resolveWorkspaceGithubRuntimeConfig>> = {
      source: "none",
      token: null,
      defaultRepo: null,
      githubLogin: null,
    }
    try {
      ghCfg = await resolveWorkspaceGithubRuntimeConfig(adminClient(), {
        workspaceId: ctx.workspaceId,
        ownerId: ctx.userId,
        isOwnerHint: Boolean(ctx.isOwner),
      })
    } catch {
      // Degrade cleanly if service role is unconfigured in local/offline environments.
    }

    const savedBinding = project ? await loadSavedBinding(ctx, project.id) : null

    const fallbackRepo = ghCfg.defaultRepo
      ? ghCfg.defaultRepo
      : ghCfg.githubLogin && REPO_NAME_RE.test(projectName)
        ? `${ghCfg.githubLogin}/${projectName}`
        : null

    return NextResponse.json({
      projectId: project?.id ?? null,
      projectName,
      binding: savedBinding,
      defaults: {
        productRepo: savedBinding?.productRepo ?? fallbackRepo,
        landingRepo: savedBinding?.landingRepo ?? fallbackRepo,
        targetPath: savedBinding?.targetPath ?? DEFAULT_LANDING_TARGET_PATH,
        liveUrl: savedBinding?.liveUrl ?? null,
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load landing sync configuration"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const { name: rawName } = await params
    const resolved = await resolveProjectContext(rawName)
    if ("error" in resolved) return resolved.error
    const { ctx, state, projectName, project } = resolved

    const rawBody: unknown = await request.json().catch(() => Symbol.for("invalid-json"))
    if (
      rawBody === Symbol.for("invalid-json") ||
      !rawBody ||
      typeof rawBody !== "object" ||
      Array.isArray(rawBody)
    ) {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
    }
    const body = rawBody as Record<string, unknown>

    const validated = validateLandingBinding({
      productRepo: body.productRepo,
      landingRepo: body.landingRepo,
      targetPath: body.targetPath,
      liveUrl: body.liveUrl,
    })
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }
    const binding = validated.value

    const releaseSummary =
      typeof body.releaseSummary === "string"
        ? body.releaseSummary.trim().replace(/\s+/g, " ").slice(0, 180)
        : ""

    if (project?.id) {
      await upsertProjectLandingBinding(ctx, project.id, binding)
    }

    const roster = state.agents.map((a) => ({
      key: a.runtimeAgent,
      displayName: a.displayName,
      isChief: a.kind === "chief_of_staff",
    }))

    const goal = releaseSummary
      ? `Update landing page for ${projectName} (${binding.landingRepo}): ${releaseSummary}`.slice(0, 280)
      : `Update landing page for ${projectName} (${binding.landingRepo}) from shipped changes in ${binding.productRepo}`.slice(
          0,
          280,
        )

    const proposal = composeLaunchSwarmBrief({
      goal,
      story: releaseSummary || null,
      landingBinding: binding,
      roster,
      budgetCents: 40,
    })
    if (!proposal) {
      return NextResponse.json({ error: "Could not compose landing sync brief" }, { status: 400 })
    }

    const scope = { workspaceId: ctx.workspaceId, ownerId: ctx.userId }
    const defaultAgentKey = state.chief?.runtimeAgent ?? proposal.agentKey
    const conversationId = project
      ? (await ensureCentralConversation(ctx.supabase, scope, project.id, defaultAgentKey)).id
      : null

    const [createdBrief] = await createBriefs(ctx.supabase, scope, {
      projectId: project?.id ?? null,
      conversationId,
      proposals: [proposal],
      defaultAgentKey,
    })

    return NextResponse.json(
      {
        ok: true,
        briefId: createdBrief.id,
        projectId: project?.id ?? null,
        binding,
      },
      { status: 201 },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to stage landing sync swarm"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
