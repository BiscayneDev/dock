import type { SupabaseClient } from "@supabase/supabase-js"
import { adminClient } from "@/lib/tenancy"
import { withSettlement } from "@/lib/venture-settlement"
import {
  loadProfile,
  loadVentureProfile,
  type Answer,
  type ProfileView,
} from "@/lib/onboarding-server"
import { OTHER, optionLabel } from "@/lib/onboarding-spec"
import { connectionView } from "@/lib/shipyard-connect-server"
import { getGithubConnectionView } from "@/lib/github-connect-server"
import { connectionStatus } from "@/lib/connector"
import { getCommerceConnectionView } from "@/lib/commerce-rail-server"
import {
  PLAYBOOK_MEMORY_PREFIX,
  buildVenturePlaybook,
  emptyPlaybookState,
  parsePlaybookStateFromMemory,
  serializePlaybookStateToMemory,
  type HydratedVenturePlaybook,
  type PlaybookBriefSummary,
  type PlaybookPersistedState,
  type PlaybookReadinessInput,
  type VentureListItem,
  type VentureProfileSnapshot,
} from "@/lib/venture-playbook"

type RawRow = Record<string, unknown>

const VALID_BRIEF_STATES = new Set<PlaybookBriefSummary["state"]>([
  "proposed",
  "approved",
  "running",
  "succeeded",
  "failed",
  "cancelled",
])

function isBriefState(value: unknown): value is PlaybookBriefSummary["state"] {
  return typeof value === "string" && VALID_BRIEF_STATES.has(value as PlaybookBriefSummary["state"])
}

function adminOrNull(): SupabaseClient | null {
  try {
    return adminClient()
  } catch {
    return null
  }
}

function answerFromRow(row: RawRow, choice: string, other: string | null, skip: string): Answer {
  return {
    choice: typeof row[choice] === "string" ? (row[choice] as string) : null,
    other: other && typeof row[other] === "string" ? (row[other] as string) : null,
    skipped: row[skip] === true,
  }
}

function profileFromRow(row: RawRow | null | undefined): ProfileView | null {
  if (!row) return null
  return {
    goal: typeof row.goal === "string" ? row.goal : null,
    goalSkipped: row.goal_skipped === true,
    source: {
      ...answerFromRow(row, "source_choice", null, "source_skipped"),
      repo: typeof row.source_repo === "string" ? row.source_repo : null,
    },
    story: answerFromRow(row, "story_choice", "story_other", "story_skipped"),
    stage: answerFromRow(row, "stage_choice", "stage_other", "stage_skipped"),
    direction: answerFromRow(row, "direction_choice", "direction_other", "direction_skipped"),
    customer: answerFromRow(row, "customer_choice", "customer_other", "customer_skipped"),
    pricing: {
      ...answerFromRow(row, "pricing_model", "pricing_other", "pricing_skipped"),
      payment: typeof row.payment_method === "string" ? row.payment_method : null,
    },
    acquisition: answerFromRow(row, "acquisition_choice", "acquisition_other", "acquisition_skipped"),
    rulesSkipped: row.rules_skipped === true,
  }
}

function answerLabel(group: string, ans: Answer | null | undefined): string | null {
  if (!ans || ans.skipped || !ans.choice) return null
  if (ans.choice === OTHER) {
    const custom = ans.other?.trim()
    return custom || null
  }
  return optionLabel(group, ans.choice) ?? ans.choice
}

export function profileViewToVentureSnapshot(
  profile: ProfileView | null,
  fallbackGoal: string,
): VentureProfileSnapshot {
  const goal =
    (profile && !profile.goalSkipped && profile.goal?.trim()) ||
    fallbackGoal.trim() ||
    ""
  if (!profile) {
    return { goal }
  }
  const sourceBase = answerLabel("source", profile.source)
  const source =
    sourceBase && profile.source.repo?.trim()
      ? `${sourceBase} (${profile.source.repo.trim()})`
      : sourceBase
  const payment =
    !profile.pricing.skipped && profile.pricing.payment
      ? optionLabel("payment", profile.pricing.payment) ?? profile.pricing.payment
      : null

  return {
    goal,
    stage: answerLabel("stage", profile.stage),
    direction: answerLabel("direction", profile.direction),
    customer: answerLabel("customer", profile.customer),
    pricing: answerLabel("pricing", profile.pricing),
    payment,
    acquisition: answerLabel("acquisition", profile.acquisition),
    story: answerLabel("story", profile.story),
    source,
  }
}

export async function loadVenturePlaybookState(
  supabase: SupabaseClient,
  workspaceId: string,
  projectId: string,
): Promise<PlaybookPersistedState> {
  try {
    const { data, error } = await supabase
      .from("memory_items")
      .select("content")
      .eq("workspace_id", workspaceId)
      .eq("project_id", projectId)
      .eq("scope", "project")
      .eq("type", "fact")
      .like("content", `${PLAYBOOK_MEMORY_PREFIX}%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error || !data) return emptyPlaybookState()
    const row = data as unknown as RawRow
    return parsePlaybookStateFromMemory(typeof row.content === "string" ? row.content : null)
  } catch {
    return emptyPlaybookState()
  }
}

export async function saveVenturePlaybookState(
  supabase: SupabaseClient,
  workspaceId: string,
  ownerId: string,
  projectId: string,
  nextState: PlaybookPersistedState,
): Promise<PlaybookPersistedState> {
  const prior = await loadVenturePlaybookState(supabase, workspaceId, projectId)
  const now = new Date().toISOString()
  const serialized = serializePlaybookStateToMemory({
    ...nextState,
    updatedAt: now,
  })
  const normalized = parsePlaybookStateFromMemory(serialized)

  const { error: delErr } = await supabase
    .from("memory_items")
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("project_id", projectId)
    .eq("scope", "project")
    .like("content", `${PLAYBOOK_MEMORY_PREFIX}%`)
  if (delErr) {
    throw new Error(`memory_items delete: ${delErr.message}`)
  }

  const { error: insErr } = await supabase.from("memory_items").insert({
    workspace_id: workspaceId,
    owner_id: ownerId,
    project_id: projectId,
    scope: "project",
    type: "fact",
    content: serialized,
  })
  if (insErr) {
    throw new Error(`memory_items insert: ${insErr.message}`)
  }

  const nextName = normalized.companyName?.trim() ?? ""
  const priorName = prior.companyName?.trim() ?? ""
  if (nextName && nextName !== priorName) {
    await supabase
      .from("projects")
      .update({ name: nextName.slice(0, 80), updated_at: now })
      .eq("id", projectId)
      .eq("workspace_id", workspaceId)
  }

  return normalized
}

export async function loadWorkspacePlaybookReadiness(
  supabase: SupabaseClient,
  workspaceId: string,
  isOwner = false,
): Promise<PlaybookReadinessInput> {
  const admin = adminOrNull() ?? supabase

  const [shipyardConn, githubConn, dinghyConn, commerceConn, pendingCount] = await Promise.all([
    connectionView(supabase, workspaceId).catch(() => ({ connected: false as const })),
    getGithubConnectionView(admin, { workspaceId, isOwner }).catch(() => ({
      connected: false,
      source: "none" as const,
      githubLogin: null,
      defaultRepo: null,
      tokenPrefix: null,
      scopes: [],
      createdAt: null,
    })),
    connectionStatus(supabase, workspaceId).catch(() => ({
      connected: false,
      linkedAt: null,
      lastSeenAt: null,
    })),
    getCommerceConnectionView(admin, workspaceId).catch(() => ({
      connected: false,
    })),
    (async () => {
      try {
        const { count, error } = await supabase
          .from("decisions")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId)
          .eq("status", "pending")
        return error ? 0 : (count ?? 0)
      } catch {
        return 0
      }
    })(),
  ])

  const hasInstanceInference = Boolean(
    isOwner &&
      (process.env.SHIPYARD_INFERENCE_API_KEY?.trim() ||
        process.env.SHIPYARD_INFERENCE_URL?.trim() ||
        process.env.SHIPYARD_ROUTE_KEY?.trim()),
  )
  const inferenceReady = Boolean(shipyardConn.connected || hasInstanceInference)

  return {
    inferenceReady,
    githubReady: Boolean(githubConn.connected),
    githubRepo: githubConn.defaultRepo ?? null,
    dinghyReady: Boolean(dinghyConn.connected),
    commerceReady: Boolean(commerceConn.connected),
    pendingApprovals: pendingCount,
  }
}

export async function loadHydratedVenturePlaybook(
  supabase: SupabaseClient,
  workspaceId: string,
  projectId: string,
  options?: { isOwner?: boolean },
): Promise<HydratedVenturePlaybook | null> {
  const { data: projectData, error: projectErr } = await supabase
    .from("projects")
    .select("id, name, goal, created_at")
    .eq("id", projectId)
    .eq("workspace_id", workspaceId)
    .maybeSingle()
  if (projectErr || !projectData) return null

  const projectRow = projectData as unknown as RawRow
  const projectName = typeof projectRow.name === "string" ? projectRow.name : "Untitled venture"
  const projectGoal = typeof projectRow.goal === "string" ? projectRow.goal : ""

  const [ventureProfile, wsProfile, savedState, latestConversationId, briefs, readiness] =
    await Promise.all([
      loadVentureProfile(supabase, projectId).catch(() => null),
      loadProfile(supabase, workspaceId).catch(() => null),
      loadVenturePlaybookState(supabase, workspaceId, projectId),
      (async () => {
        try {
          const { data } = await supabase
            .from("conversations")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("project_id", projectId)
            .order("updated_at", { ascending: false })
            .limit(1)
            .maybeSingle()
          const row = data as unknown as RawRow | null
          return typeof row?.id === "string" ? row.id : null
        } catch {
          return null
        }
      })(),
      (async (): Promise<PlaybookBriefSummary[]> => {
        try {
          const { data, error } = await supabase
            .from("project_briefs")
            .select("id, goal, state, project_id")
            .eq("workspace_id", workspaceId)
            .eq("project_id", projectId)
            .order("created_at", { ascending: false })
            .limit(50)
          if (error || !data) return []
          return (data as unknown as RawRow[])
            .filter((r) => typeof r.id === "string" && isBriefState(r.state))
            .map((r) => ({
              id: r.id as string,
              goal: typeof r.goal === "string" ? r.goal : "",
              state: r.state as PlaybookBriefSummary["state"],
              projectId: typeof r.project_id === "string" ? r.project_id : null,
            }))
        } catch {
          return []
        }
      })(),
      loadWorkspacePlaybookReadiness(supabase, workspaceId, options?.isOwner ?? false),
    ])

  const effectiveProfile = ventureProfile ?? wsProfile
  const profileSnapshot = profileViewToVentureSnapshot(effectiveProfile, projectGoal)
  const effectiveGoal = profileSnapshot.goal || projectGoal

  const book = buildVenturePlaybook({
    projectId,
    name: projectName,
    goal: effectiveGoal,
    conversationId: latestConversationId,
    profile: profileSnapshot,
    savedState,
    briefs,
    readiness,
  })
  return withSettlement(supabase, workspaceId, book, options?.isOwner === true)
}

export async function listWorkspaceVentures(
  supabase: SupabaseClient,
  workspaceId: string,
  options?: { activeVentureId?: string | null; isOwner?: boolean },
): Promise<{ ventures: VentureListItem[]; activeVenture: HydratedVenturePlaybook | null }> {
  let projectRows: RawRow[] = []
  try {
    const { data, error } = await supabase
      .from("projects")
      .select("id, name, goal, created_at")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
    if (error || !data) {
      return { ventures: [], activeVenture: null }
    }
    projectRows = data as unknown as RawRow[]
  } catch {
    return { ventures: [], activeVenture: null }
  }

  if (projectRows.length === 0) {
    return { ventures: [], activeVenture: null }
  }

  const projectIds = projectRows
    .map((r) => (typeof r.id === "string" ? r.id : ""))
    .filter((id) => id.length > 0)

  if (projectIds.length === 0) {
    return { ventures: [], activeVenture: null }
  }

  const [ventureProfilesByProject, wsProfile, convByProject, briefsByProject, stateByProject, readiness] =
    await Promise.all([
      (async () => {
        const map = new Map<string, ProfileView>()
        try {
          const { data, error } = await supabase
            .from("venture_profile")
            .select("*")
            .eq("workspace_id", workspaceId)
            .in("project_id", projectIds)
          if (!error && data) {
            for (const raw of data as unknown as RawRow[]) {
              const pid = typeof raw.project_id === "string" ? raw.project_id : ""
              const parsed = profileFromRow(raw)
              if (pid && parsed) map.set(pid, parsed)
            }
          }
        } catch {
          // Optional table / empty result degrades cleanly.
        }
        return map
      })(),
      loadProfile(supabase, workspaceId).catch(() => null),
      (async () => {
        const map = new Map<string, string>()
        try {
          const { data, error } = await supabase
            .from("conversations")
            .select("id, project_id, updated_at")
            .eq("workspace_id", workspaceId)
            .in("project_id", projectIds)
            .order("updated_at", { ascending: false })
            .limit(200)
          if (!error && data) {
            for (const raw of data as unknown as RawRow[]) {
              const pid = typeof raw.project_id === "string" ? raw.project_id : ""
              const cid = typeof raw.id === "string" ? raw.id : ""
              if (pid && cid && !map.has(pid)) {
                map.set(pid, cid)
              }
            }
          }
        } catch {
          // Degrade cleanly.
        }
        return map
      })(),
      (async () => {
        const map = new Map<string, PlaybookBriefSummary[]>()
        try {
          const { data, error } = await supabase
            .from("project_briefs")
            .select("id, goal, state, project_id")
            .eq("workspace_id", workspaceId)
            .in("project_id", projectIds)
            .order("created_at", { ascending: false })
            .limit(200)
          if (!error && data) {
            for (const raw of data as unknown as RawRow[]) {
              const pid = typeof raw.project_id === "string" ? raw.project_id : ""
              const id = typeof raw.id === "string" ? raw.id : ""
              if (!pid || !id || !isBriefState(raw.state)) continue
              const entry: PlaybookBriefSummary = {
                id,
                goal: typeof raw.goal === "string" ? raw.goal : "",
                state: raw.state,
                projectId: pid,
              }
              const list = map.get(pid)
              if (list) list.push(entry)
              else map.set(pid, [entry])
            }
          }
        } catch {
          // Degrade cleanly.
        }
        return map
      })(),
      (async () => {
        const map = new Map<string, PlaybookPersistedState>()
        try {
          const { data, error } = await supabase
            .from("memory_items")
            .select("project_id, content, created_at")
            .eq("workspace_id", workspaceId)
            .eq("scope", "project")
            .eq("type", "fact")
            .like("content", `${PLAYBOOK_MEMORY_PREFIX}%`)
            .in("project_id", projectIds)
            .order("created_at", { ascending: false })
            .limit(200)
          if (!error && data) {
            for (const raw of data as unknown as RawRow[]) {
              const pid = typeof raw.project_id === "string" ? raw.project_id : ""
              if (!pid || map.has(pid)) continue
              map.set(pid, parsePlaybookStateFromMemory(typeof raw.content === "string" ? raw.content : null))
            }
          }
        } catch {
          // Degrade cleanly.
        }
        return map
      })(),
      loadWorkspacePlaybookReadiness(supabase, workspaceId, options?.isOwner ?? false),
    ])

  const hydratedById = new Map<string, HydratedVenturePlaybook>()
  const ventures: VentureListItem[] = []

  for (const row of projectRows) {
    const projectId = typeof row.id === "string" ? row.id : ""
    if (!projectId) continue
    const projectName = typeof row.name === "string" ? row.name : "Untitled venture"
    const projectGoal = typeof row.goal === "string" ? row.goal : ""
    const createdAt = typeof row.created_at === "string" ? row.created_at : null

    const effectiveProfile = ventureProfilesByProject.get(projectId) ?? wsProfile
    const profileSnapshot = profileViewToVentureSnapshot(effectiveProfile, projectGoal)
    const effectiveGoal = profileSnapshot.goal || projectGoal
    const projectBriefs = briefsByProject.get(projectId) ?? []
    const savedState = stateByProject.get(projectId) ?? emptyPlaybookState()
    const conversationId = convByProject.get(projectId) ?? null

    const hydrated = buildVenturePlaybook({
      projectId,
      name: projectName,
      goal: effectiveGoal,
      conversationId,
      profile: profileSnapshot,
      savedState,
      briefs: projectBriefs,
      readiness,
    })

    hydratedById.set(projectId, hydrated)
    const currentStage = hydrated.stages.find((s) => s.id === hydrated.currentStageId)

    ventures.push({
      projectId,
      name: hydrated.name,
      goal: hydrated.goal,
      conversationId: hydrated.conversationId,
      currentStageId: hydrated.currentStageId,
      currentStageLabel: currentStage?.label ?? hydrated.currentStageId,
      completedCount: hydrated.completedCount,
      totalCount: hydrated.totalCount,
      briefCount: projectBriefs.length,
      createdAt,
    })
  }

  const requestedId = options?.activeVentureId?.trim() || null
  const activeVenture =
    (requestedId ? hydratedById.get(requestedId) : null) ??
    (ventures.length > 0 ? (hydratedById.get(ventures[0].projectId) ?? null) : null)

  return {
    ventures,
    activeVenture: activeVenture
      ? await withSettlement(supabase, workspaceId, activeVenture, options?.isOwner === true)
      : null,
  }
}
