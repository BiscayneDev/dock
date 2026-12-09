import { NextResponse } from "next/server"
import {
  CHIEF_RUNTIME_AGENT,
  currentUser,
  ensureWorkspace,
  loadWorkspaceState,
  resolveUserWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import {
  createAssistantConversation,
  isUuid,
  type AssistantContext,
} from "@/lib/assistant-store"
import { isInstanceOwnerEmail } from "@/lib/owner-gate"
import {
  loadProfile,
  loadRules,
  loadVentureProfile,
} from "@/lib/onboarding-server"
import {
  createBriefs,
  ensureCentralConversation,
  maxBriefBudgetCents,
} from "@/lib/briefs-store"
import { composeLaunchSwarmBrief } from "@/lib/launch-swarm"
import {
  buildIdeaWorkshopPrompt,
  buildPlaybookSwarmGoal,
  isPlaybookTaskId,
  type PlaybookPersistedState,
  type PlaybookTaskId,
} from "@/lib/venture-playbook"
import {
  loadHydratedVenturePlaybook,
  loadVenturePlaybookState,
  profileViewToVentureSnapshot,
  saveVenturePlaybookState,
} from "@/lib/venture-playbook-server"

export const dynamic = "force-dynamic"

type RawRow = Record<string, unknown>

async function authenticateAndScope(params: Promise<{ id: string }>) {
  const { id } = await params
  const projectId = typeof id === "string" ? id.trim() : ""
  if (!isUuid(projectId)) {
    return { error: NextResponse.json({ error: "Venture not found" }, { status: 404 }) }
  }

  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) {
    return { error: NextResponse.json({ error: "Not signed in" }, { status: 401 }) }
  }

  const ws = await ensureWorkspace(supabase, user)
  const resolved = await resolveUserWorkspace(supabase, user.id).catch(() => null)
  const isOwner =
    isInstanceOwnerEmail(user.email ?? null, process.env.DOCK_OWNER_EMAIL) ||
    resolved?.role === "owner"

  const { data: projectData, error: projectErr } = await supabase
    .from("projects")
    .select("id, name, goal")
    .eq("id", projectId)
    .eq("workspace_id", ws.id)
    .maybeSingle()

  if (projectErr || !projectData) {
    return { error: NextResponse.json({ error: "Venture not found" }, { status: 404 }) }
  }

  const row = projectData as unknown as RawRow
  const project = {
    id: row.id as string,
    name: typeof row.name === "string" ? row.name : "Untitled venture",
    goal: typeof row.goal === "string" ? row.goal : "",
  }

  return {
    supabase,
    userId: user.id,
    email: user.email ?? null,
    workspaceId: ws.id,
    isOwner,
    project,
  }
}

function cleanPatchField(value: unknown, max: number): string | null {
  if (value === null || value === "") return null
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, max) : null
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await authenticateAndScope(params)
    if ("error" in ctx) return ctx.error

    const playbook = await loadHydratedVenturePlaybook(
      ctx.supabase,
      ctx.workspaceId,
      ctx.project.id,
      { isOwner: ctx.isOwner },
    )
    if (!playbook) {
      return NextResponse.json({ error: "Venture not found" }, { status: 404 })
    }

    return NextResponse.json(
      { ok: true, playbook },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load venture playbook"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await authenticateAndScope(params)
    if ("error" in ctx) return ctx.error

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 })
    }

    const current = await loadVenturePlaybookState(ctx.supabase, ctx.workspaceId, ctx.project.id)
    const completedSet = new Set<PlaybookTaskId>(current.completedTaskIds)

    if (body.completeTaskId !== undefined) {
      if (!isPlaybookTaskId(body.completeTaskId)) {
        return NextResponse.json({ error: "Invalid completeTaskId" }, { status: 400 })
      }
      completedSet.add(body.completeTaskId)
    }

    if (body.uncompleteTaskId !== undefined) {
      if (!isPlaybookTaskId(body.uncompleteTaskId)) {
        return NextResponse.json({ error: "Invalid uncompleteTaskId" }, { status: 400 })
      }
      completedSet.delete(body.uncompleteTaskId)
    }

    const nextState: PlaybookPersistedState = {
      companyName:
        body.companyName !== undefined
          ? cleanPatchField(body.companyName, 80)
          : current.companyName ?? null,
      tagline:
        body.tagline !== undefined
          ? cleanPatchField(body.tagline, 180)
          : current.tagline ?? null,
      icp:
        body.icp !== undefined
          ? cleanPatchField(body.icp, 280)
          : current.icp ?? null,
      offer:
        body.offer !== undefined
          ? cleanPatchField(body.offer, 280)
          : current.offer ?? null,
      pricing:
        body.pricing !== undefined
          ? cleanPatchField(body.pricing, 140)
          : current.pricing ?? null,
      advantage:
        body.advantage !== undefined
          ? cleanPatchField(body.advantage, 280)
          : current.advantage ?? null,
      domain:
        body.domain !== undefined
          ? cleanPatchField(body.domain, 120)
          : current.domain ?? null,
      completedTaskIds: Array.from(completedSet),
      taskBriefIds: { ...current.taskBriefIds },
      updatedAt: new Date().toISOString(),
    }

    await saveVenturePlaybookState(
      ctx.supabase,
      ctx.workspaceId,
      ctx.userId,
      ctx.project.id,
      nextState,
    )

    const playbook = await loadHydratedVenturePlaybook(
      ctx.supabase,
      ctx.workspaceId,
      ctx.project.id,
      { isOwner: ctx.isOwner },
    )
    if (!playbook) {
      return NextResponse.json({ error: "Venture not found" }, { status: 404 })
    }

    return NextResponse.json({ ok: true, playbook })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update venture playbook"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await authenticateAndScope(params)
    if ("error" in ctx) return ctx.error

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const action = typeof body?.action === "string" ? body.action.trim() : ""

    if (action === "stage_custom_mission") {
      const missionId = typeof body?.missionId === "string" ? body.missionId.trim() : ""
      if (!missionId) {
        return NextResponse.json({ error: "missionId is required" }, { status: 400 })
      }
      const [ventureProfile, wsProfile, savedState, wsRules, ventureRules, wsState] =
        await Promise.all([
          loadVentureProfile(ctx.supabase, ctx.project.id).catch(() => null),
          loadProfile(ctx.supabase, ctx.workspaceId).catch(() => null),
          loadVenturePlaybookState(ctx.supabase, ctx.workspaceId, ctx.project.id),
          loadRules(ctx.supabase, ctx.workspaceId, null).catch(() => []),
          loadRules(ctx.supabase, ctx.workspaceId, ctx.project.id).catch(() => []),
          loadWorkspaceState(ctx.supabase, ctx.workspaceId),
        ])

      const mission = (savedState.customMissions ?? []).find((m) => m.id === missionId)
      if (!mission) {
        return NextResponse.json({ error: "Custom mission not found" }, { status: 404 })
      }

      const effectiveProfile = ventureProfile ?? wsProfile
      const profileSnapshot = profileViewToVentureSnapshot(effectiveProfile, ctx.project.goal)
      const rules = Array.from(
        new Set([...wsRules, ...ventureRules].filter((r) => r.enabled).map((r) => r.text)),
      )
      const roster = wsState.agents.map((a) => ({
        key: a.runtimeAgent,
        displayName: a.displayName,
        isChief: a.kind === "chief_of_staff",
      }))
      const budgetCents = Math.min(40, maxBriefBudgetCents())

      const proposal = composeLaunchSwarmBrief({
        goal: mission.swarmGoal,
        source: profileSnapshot.source ?? null,
        story: profileSnapshot.story ?? null,
        stage: profileSnapshot.stage ?? null,
        direction: profileSnapshot.direction ?? null,
        customer: savedState.icp || profileSnapshot.customer || null,
        pricing: savedState.pricing || profileSnapshot.pricing || null,
        payment: profileSnapshot.payment ?? null,
        acquisition: profileSnapshot.acquisition ?? null,
        rules,
        roster,
        budgetCents,
      })

      if (!proposal) {
        return NextResponse.json({ error: "Could not compose swarm brief" }, { status: 400 })
      }

      const scope = { workspaceId: ctx.workspaceId, ownerId: ctx.userId }
      const defaultAgentKey = wsState.chief?.runtimeAgent ?? proposal.agentKey
      const conversationId = (
        await ensureCentralConversation(ctx.supabase, scope, ctx.project.id, defaultAgentKey)
      ).id

      const [brief] = await createBriefs(ctx.supabase, scope, {
        projectId: ctx.project.id,
        conversationId,
        proposals: [proposal],
        defaultAgentKey,
      })

      const nextState: PlaybookPersistedState = {
        ...savedState,
        customMissions: (savedState.customMissions ?? []).map((m) =>
          m.id === missionId ? { ...m, linkedBriefId: brief.id } : m,
        ),
        customMissionBriefIds: {
          ...(savedState.customMissionBriefIds ?? {}),
          [missionId]: brief.id,
        },
        updatedAt: new Date().toISOString(),
      }

      await saveVenturePlaybookState(
        ctx.supabase,
        ctx.workspaceId,
        ctx.userId,
        ctx.project.id,
        nextState,
      )
      const playbook = await loadHydratedVenturePlaybook(
        ctx.supabase,
        ctx.workspaceId,
        ctx.project.id,
      )
      return NextResponse.json({ ok: true, brief, playbook }, { status: 201 })
    }

    if (action === "stage_task_swarm") {
      if (!isPlaybookTaskId(body?.taskId)) {
        return NextResponse.json({ error: "Valid taskId is required" }, { status: 400 })
      }
      const taskId: PlaybookTaskId = body.taskId

      const [ventureProfile, wsProfile, savedState, wsRules, ventureRules, wsState] =
        await Promise.all([
          loadVentureProfile(ctx.supabase, ctx.project.id).catch(() => null),
          loadProfile(ctx.supabase, ctx.workspaceId).catch(() => null),
          loadVenturePlaybookState(ctx.supabase, ctx.workspaceId, ctx.project.id),
          loadRules(ctx.supabase, ctx.workspaceId, null).catch(() => []),
          loadRules(ctx.supabase, ctx.workspaceId, ctx.project.id).catch(() => []),
          loadWorkspaceState(ctx.supabase, ctx.workspaceId),
        ])

      const effectiveProfile = ventureProfile ?? wsProfile
      const profileSnapshot = profileViewToVentureSnapshot(effectiveProfile, ctx.project.goal)
      const effectiveGoal = profileSnapshot.goal || ctx.project.goal

      const swarmGoal = buildPlaybookSwarmGoal(taskId, {
        name: ctx.project.name,
        goal: effectiveGoal,
        profile: profileSnapshot,
        state: savedState,
      })

      const rules = Array.from(
        new Set([...wsRules, ...ventureRules].filter((r) => r.enabled).map((r) => r.text)),
      )
      const roster = wsState.agents.map((a) => ({
        key: a.runtimeAgent,
        displayName: a.displayName,
        isChief: a.kind === "chief_of_staff",
      }))
      const budgetCents = Math.min(40, maxBriefBudgetCents())

      const proposal = composeLaunchSwarmBrief({
        goal: swarmGoal,
        source: profileSnapshot.source ?? null,
        story: profileSnapshot.story ?? null,
        stage: profileSnapshot.stage ?? null,
        direction: profileSnapshot.direction ?? null,
        customer: savedState.icp || profileSnapshot.customer || null,
        pricing: savedState.pricing || profileSnapshot.pricing || null,
        payment: profileSnapshot.payment ?? null,
        acquisition: profileSnapshot.acquisition ?? null,
        rules,
        roster,
        budgetCents,
      })

      if (!proposal) {
        return NextResponse.json({ error: "Could not compose swarm brief" }, { status: 400 })
      }

      const scope = { workspaceId: ctx.workspaceId, ownerId: ctx.userId }
      const defaultAgentKey = wsState.chief?.runtimeAgent ?? proposal.agentKey
      const conversationId = (
        await ensureCentralConversation(ctx.supabase, scope, ctx.project.id, defaultAgentKey)
      ).id

      const [brief] = await createBriefs(ctx.supabase, scope, {
        projectId: ctx.project.id,
        conversationId,
        proposals: [proposal],
        defaultAgentKey,
      })

      const nextState: PlaybookPersistedState = {
        ...savedState,
        taskBriefIds: {
          ...savedState.taskBriefIds,
          [taskId]: brief.id,
        },
        updatedAt: new Date().toISOString(),
      }

      await saveVenturePlaybookState(
        ctx.supabase,
        ctx.workspaceId,
        ctx.userId,
        ctx.project.id,
        nextState,
      )

      const playbook = await loadHydratedVenturePlaybook(
        ctx.supabase,
        ctx.workspaceId,
        ctx.project.id,
        { isOwner: ctx.isOwner },
      )

      return NextResponse.json({ ok: true, brief, playbook }, { status: 201 })
    }

    if (action === "iron_out_idea") {
      const [ventureProfile, wsProfile, savedState, existingConv] = await Promise.all([
        loadVentureProfile(ctx.supabase, ctx.project.id).catch(() => null),
        loadProfile(ctx.supabase, ctx.workspaceId).catch(() => null),
        loadVenturePlaybookState(ctx.supabase, ctx.workspaceId, ctx.project.id),
        (async () => {
          try {
            const { data } = await ctx.supabase
              .from("conversations")
              .select("id")
              .eq("workspace_id", ctx.workspaceId)
              .eq("project_id", ctx.project.id)
              .order("updated_at", { ascending: false })
              .limit(1)
              .maybeSingle()
            const row = data as unknown as RawRow | null
            return typeof row?.id === "string" ? row.id : null
          } catch {
            return null
          }
        })(),
      ])

      let conversationId = existingConv
      if (!conversationId) {
        const actx: AssistantContext = {
          supabase: ctx.supabase,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          email: ctx.email,
          isOwner: ctx.isOwner,
        }
        const created = await createAssistantConversation(actx, {
          title: savedState.companyName || ctx.project.name,
          agent: CHIEF_RUNTIME_AGENT,
          projectId: ctx.project.id,
        })
        conversationId = created.id
      }

      const effectiveProfile = ventureProfile ?? wsProfile
      const profileSnapshot = profileViewToVentureSnapshot(effectiveProfile, ctx.project.goal)
      const effectiveGoal = profileSnapshot.goal || ctx.project.goal

      const prefill = buildIdeaWorkshopPrompt({
        name: ctx.project.name,
        goal: effectiveGoal,
        profile: profileSnapshot,
        state: savedState,
      })

      const assistantUrl =
        "/assistant?conversation=" +
        encodeURIComponent(conversationId) +
        "&prefill=" +
        encodeURIComponent(prefill)

      return NextResponse.json({
        ok: true,
        conversationId,
        assistantUrl,
        prefill,
      })
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Playbook action failed"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
