import { NextResponse } from "next/server"
import {
  CHIEF_RUNTIME_AGENT,
  currentUser,
  ensureWorkspace,
  loadWorkspaceState,
  sessionClient,
} from "@/lib/tenancy"
import {
  appendAssistantMessage,
  assistantContext,
  createAssistantConversation,
} from "@/lib/assistant-store"
import { PRESET_RULES } from "@/lib/onboarding-spec"
import { architectVentureFromPitch } from "@/lib/venture-architect"
import { MAX_PITCH_CHARS } from "@/lib/venture-architect-pure"
import { emptyPlaybookState } from "@/lib/venture-playbook"
import { saveVenturePlaybookState } from "@/lib/venture-playbook-server"
import { composeLaunchSwarmBrief } from "@/lib/launch-swarm"
import { createBriefs, maxBriefBudgetCents } from "@/lib/briefs-store"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function POST(request: Request) {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 })
  }

  const body = (await request.json().catch(() => ({}))) as { pitch?: unknown }
  const pitch = typeof body.pitch === "string" ? body.pitch.trim() : ""
  if (pitch.length < 12) {
    return NextResponse.json(
      { error: "Tell us a little more about your idea (at least 12 characters)." },
      { status: 400 },
    )
  }
  const boundedPitch = pitch.slice(0, MAX_PITCH_CHARS)

  const ws = await ensureWorkspace(supabase, user)
  const arch = await architectVentureFromPitch(boundedPitch)

  // 1. Create the project row
  const { data: project, error: projectErr } = await supabase
    .from("projects")
    .insert({
      workspace_id: ws.id,
      name: arch.name.slice(0, 80),
      goal: arch.oneLiner.slice(0, 280),
    })
    .select("id, name, goal")
    .single()

  if (projectErr || !project) {
    return NextResponse.json(
      { error: projectErr?.message ?? "Could not create venture project." },
      { status: 500 },
    )
  }

  const projectId = project.id as string
  const projectName = (project.name as string) || arch.name

  // 2. Create venture_profile row (goal <= 300 chars per DB check constraint)
  await supabase.from("venture_profile").upsert(
    {
      project_id: projectId,
      workspace_id: ws.id,
      goal: arch.oneLiner.slice(0, 280),
      source_choice: "blank",
      source_skipped: false,
      stage_choice: "just_me",
      stage_skipped: false,
      direction_choice: "carry_on",
      direction_skipped: false,
      customer_choice: "something_else",
      customer_other: arch.icp.slice(0, 280),
      customer_skipped: false,
      pricing_model: "something_else",
      pricing_other: arch.pricing.slice(0, 280),
      payment_method: "both",
      pricing_skipped: false,
      acquisition_choice: "founder_social",
      acquisition_skipped: false,
      rules_skipped: false,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "project_id" },
  )

  // 3. Seed default safety rules for the venture
  const defaultRules = PRESET_RULES.map((preset) => ({
    workspace_id: ws.id,
    project_id: projectId,
    preset_key: preset.key,
    text: preset.text,
    enabled: true,
  }))
  if (defaultRules.length > 0) {
    await supabase.from("workspace_rules").insert(defaultRules)
  }

  // 4. Persist verbatim raw founder pitch into project memory so every swarm can read it
  await supabase.from("memory_items").insert({
    workspace_id: ws.id,
    owner_id: user.id,
    project_id: projectId,
    scope: "project",
    type: "fact",
    content: `[pitch:v1] ${boundedPitch}`.slice(0, 3990),
  })

  // 5. Create Chief of Staff conversation with the sharp, non-regurgitative opening message
  const ctx = await assistantContext()
  let conversationId: string | null = null
  if (ctx) {
    try {
      const conv = await createAssistantConversation(ctx, {
        title: projectName,
        agent: CHIEF_RUNTIME_AGENT,
        projectId,
      })
      conversationId = conv.id
      await appendAssistantMessage(ctx, conv.id, {
        role: "user",
        content: boundedPitch,
        agent: CHIEF_RUNTIME_AGENT,
      })
      await appendAssistantMessage(ctx, conv.id, {
        role: "assistant",
        content: arch.chiefOpeningMessage,
        agent: CHIEF_RUNTIME_AGENT,
      })
    } catch {
      conversationId = null
    }
  }

  // 6. Stage Mission #1 as a $0 proposed swarm brief so the user can review & run immediately
  let firstBriefId: string | null = null
  const firstMission = arch.missions[0] ?? null
  if (firstMission && conversationId) {
    try {
      const wsState = await loadWorkspaceState(supabase, ws.id)
      const roster = wsState.agents.map((a) => ({
        key: a.runtimeAgent,
        displayName: a.displayName,
        isChief: a.kind === "chief_of_staff",
      }))
      const budgetCents = Math.min(40, maxBriefBudgetCents())
      const proposal = composeLaunchSwarmBrief({
        goal: firstMission.swarmGoal,
        source: "blank",
        stage: "just_me",
        direction: "carry_on",
        customer: arch.icp,
        pricing: arch.pricing,
        payment: "both",
        acquisition: "founder_social",
        rules: PRESET_RULES.map((r) => r.text),
        roster,
        budgetCents,
      })
      if (proposal) {
        const defaultAgentKey = wsState.chief?.runtimeAgent ?? proposal.agentKey
        const created = await createBriefs(
          supabase,
          { workspaceId: ws.id, ownerId: user.id },
          {
            projectId,
            conversationId,
            proposals: [proposal],
            defaultAgentKey,
          },
        )
        firstBriefId = created[0]?.id ?? null
      }
    } catch {
      firstBriefId = null
    }
  }

  // 7. Save pre-populated Playbook state with extracted thesis + bespoke missions
  const customMissionBriefIds: Record<string, string> = {}
  if (firstMission && firstBriefId) {
    customMissionBriefIds[firstMission.id] = firstBriefId
  }
  const initialState = {
    ...emptyPlaybookState(),
    companyName: projectName,
    tagline: arch.oneLiner.slice(0, 180),
    icp: arch.icp,
    offer: arch.wedgeOffer,
    pricing: arch.pricing,
    advantage: arch.advantage,
    painPoint: arch.painPoint,
    biggestRisk: arch.biggestRisk,
    nameOptions: arch.nameOptions,
    customMissions: arch.missions.map((m) => ({
      ...m,
      linkedBriefId: m.id === firstMission?.id ? firstBriefId : null,
    })),
    customMissionBriefIds,
    updatedAt: new Date().toISOString(),
  }

  await saveVenturePlaybookState(supabase, ws.id, user.id, projectId, initialState)

  return NextResponse.json(
    {
      ok: true,
      projectId,
      name: projectName,
      oneLiner: arch.oneLiner,
      conversationId,
      firstBriefId,
      architect: arch,
    },
    { status: 201 },
  )
}
