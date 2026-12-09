/**
 * Pure Venture Launch Playbook engine.
 *
 * ZERO runtime imports and NO I/O so `node --test` runs this directly under Node 25
 * native type-stripping. Shared contract across API routes, server helpers, and UI.
 */

export type PlaybookStageId = "idea" | "identity" | "build" | "sell"

export type PlaybookTaskOwner = "user" | "agent" | "approval"

export type PlaybookTaskStatus = "done" | "in_progress" | "ready"

export type PlaybookTaskId =
  | "idea-workshop"
  | "market-teardown"
  | "offer-and-pricing"
  | "company-name"
  | "brand-and-domain"
  | "company-kit"
  | "mvp-spec"
  | "landing-page"
  | "revenue-rail"
  | "icp-outreach-list"
  | "launch-channels"
  | "first-revenue"

export interface VentureProfileSnapshot {
  goal: string
  stage?: string | null
  direction?: string | null
  customer?: string | null
  pricing?: string | null
  payment?: string | null
  acquisition?: string | null
  story?: string | null
  source?: string | null
}

export interface CustomPlaybookMission {
  id: string
  stageId: PlaybookStageId
  title: string
  description: string
  swarmGoal: string
  linkedBriefId?: string | null
}

export interface PlaybookPersistedState {
  companyName?: string | null
  tagline?: string | null
  icp?: string | null
  offer?: string | null
  pricing?: string | null
  advantage?: string | null
  domain?: string | null
  painPoint?: string | null
  biggestRisk?: string | null
  nameOptions?: string[]
  customMissions?: CustomPlaybookMission[]
  completedTaskIds: PlaybookTaskId[]
  taskBriefIds: Partial<Record<PlaybookTaskId, string>>
  customMissionBriefIds?: Record<string, string>
  updatedAt?: string | null
}

export interface PlaybookBriefSummary {
  id: string
  goal: string
  state: "proposed" | "approved" | "running" | "succeeded" | "failed" | "cancelled"
  projectId: string | null
}

export interface PlaybookReadinessInput {
  inferenceReady?: boolean
  githubReady?: boolean
  githubRepo?: string | null
  dinghyReady?: boolean
  commerceReady?: boolean
  pendingApprovals?: number
}

export interface PlaybookTaskView {
  id: PlaybookTaskId
  stageId: PlaybookStageId
  title: string
  description: string
  owner: PlaybookTaskOwner
  ownerLabel: "User task" | "Agent task" | "Needs approval"
  status: PlaybookTaskStatus
  ctaLabel: string
  linkedBriefId: string | null
  linkedBriefState: PlaybookBriefSummary["state"] | null
  href?: string
}

export interface PlaybookStageView {
  id: PlaybookStageId
  index: number
  label: string
  shortLabel: string
  description: string
  completedCount: number
  totalCount: number
  status: "done" | "active" | "upcoming"
  tasks: PlaybookTaskView[]
}

export interface IdentityCheckItem {
  id: "name" | "positioning" | "domain" | "repo" | "revenue" | "messaging"
  label: string
  value: string
  ready: boolean
  href?: string
}

export interface HydratedVenturePlaybook {
  projectId: string
  name: string
  goal: string
  conversationId: string | null
  profile: VentureProfileSnapshot
  state: PlaybookPersistedState
  stages: PlaybookStageView[]
  identity: IdentityCheckItem[]
  completedCount: number
  totalCount: number
  currentStageId: PlaybookStageId
  recommendedTaskId: PlaybookTaskId | null
}

export interface VentureListItem {
  projectId: string
  name: string
  goal: string
  conversationId: string | null
  currentStageId: PlaybookStageId
  currentStageLabel: string
  completedCount: number
  totalCount: number
  briefCount: number
  createdAt: string | null
}

export const PLAYBOOK_MEMORY_PREFIX = "[playbook:v1] "

export const PLAYBOOK_STAGES_META: ReadonlyArray<{
  id: PlaybookStageId
  index: number
  label: string
  shortLabel: string
  description: string
}> = [
  {
    id: "idea",
    index: 1,
    label: "Idea & positioning",
    shortLabel: "Idea",
    description: "Sharpen the buyer, urgent problem, market wedge, and first paid offer before writing code.",
  },
  {
    id: "identity",
    index: 2,
    label: "Identity & setup",
    shortLabel: "Identity",
    description: "Lock the company name, brand spec, domain candidates, repository, and messaging link.",
  },
  {
    id: "build",
    index: 3,
    label: "Build MVP",
    shortLabel: "Build",
    description: "Turn the positioning into an architecture spec, live landing page, and USDC checkout rail.",
  },
  {
    id: "sell",
    index: 4,
    label: "First customers",
    shortLabel: "Sell",
    description: "Assemble your first-25 prospect list, launch posts, and approve outreach to close first revenue.",
  },
] as const

interface TaskBlueprint {
  id: PlaybookTaskId
  stageId: PlaybookStageId
  title: string
  description: string
  owner: PlaybookTaskOwner
  ctaLabel: string
  href?: string
}

export const PLAYBOOK_TASKS_BLUEPRINT: ReadonlyArray<TaskBlueprint> = [
  {
    id: "idea-workshop",
    stageId: "idea",
    title: "Iron out the idea with Chief",
    description: "Lock your exact first buyer, their hair-on-fire problem, and the single week-1 wedge.",
    owner: "user",
    ctaLabel: "Open workshop",
  },
  {
    id: "market-teardown",
    stageId: "idea",
    title: "Competitor & market teardown",
    description: "Research top live alternatives, pricing benchmarks, and the sharpest switching wedge.",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "offer-and-pricing",
    stageId: "idea",
    title: "Lock initial offer & pricing",
    description: "Define the first paid deliverable, starter price, and USDC settlement structure.",
    owner: "user",
    ctaLabel: "Set offer",
  },
  {
    id: "company-name",
    stageId: "identity",
    title: "Pick a company name & tagline",
    description: "Set the operating name and one-line pitch used across briefs, specs, and outreach.",
    owner: "user",
    ctaLabel: "Set name",
  },
  {
    id: "brand-and-domain",
    stageId: "identity",
    title: "Domain, handle & brand spec",
    description: "Generate domain candidates, positioning pillars, and a tight visual/copy identity spec.",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "company-kit",
    stageId: "identity",
    title: "Connect GitHub repo & Dinghy",
    description: "Link a repository for draft PRs and pair Dinghy iMessage for mobile approvals.",
    owner: "approval",
    ctaLabel: "Open Connections",
    href: "/settings",
  },
  {
    id: "mvp-spec",
    stageId: "build",
    title: "Draft MVP architecture & user loop",
    description: "Map the <5-step user loop, core data model, and 48-hour first shippable milestone.",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "landing-page",
    stageId: "build",
    title: "Build landing page & offer preview",
    description: "Generate a production-ready landing page mockup with clear positioning and checkout CTA.",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "revenue-rail",
    stageId: "build",
    title: "Configure USDC revenue rail",
    description: "Connect your non-custodial Solana/Base USDC wallet or MoonPay Commerce checkout.",
    owner: "approval",
    ctaLabel: "Connect rail",
    href: "/settings",
  },
  {
    id: "icp-outreach-list",
    stageId: "sell",
    title: "Build first-25 ICP outreach plan",
    description: "Identify real communities, buyer cohorts, and personalized outreach drafts (no auto-send).",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "launch-channels",
    stageId: "sell",
    title: "Draft launch posts & GTM sequence",
    description: "Prepare launch announcements and 3 ranked Day-1 to Day-7 acquisition experiments.",
    owner: "agent",
    ctaLabel: "Stage swarm",
  },
  {
    id: "first-revenue",
    stageId: "sell",
    title: "Review & approve launch actions",
    description: "Approve staged PRs, endpoints, or outreach in Inbox so nothing ships without your sign-off.",
    owner: "approval",
    ctaLabel: "Open Inbox",
    href: "/inbox",
  },
] as const

const VALID_TASK_IDS = new Set<string>(PLAYBOOK_TASKS_BLUEPRINT.map((t) => t.id))

export function isPlaybookTaskId(value: unknown): value is PlaybookTaskId {
  return typeof value === "string" && VALID_TASK_IDS.has(value)
}

export function emptyPlaybookState(): PlaybookPersistedState {
  return {
    companyName: null,
    tagline: null,
    icp: null,
    offer: null,
    pricing: null,
    advantage: null,
    domain: null,
    painPoint: null,
    biggestRisk: null,
    nameOptions: [],
    customMissions: [],
    completedTaskIds: [],
    taskBriefIds: {},
    customMissionBriefIds: {},
    updatedAt: null,
  }
}

function cleanOptString(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, max) : null
}

export function parsePlaybookStateFromMemory(content: string | null | undefined): PlaybookPersistedState {
  if (typeof content !== "string" || !content.startsWith(PLAYBOOK_MEMORY_PREFIX)) {
    return emptyPlaybookState()
  }
  try {
    const raw = JSON.parse(content.slice(PLAYBOOK_MEMORY_PREFIX.length)) as Record<string, unknown>
    const completedTaskIds = Array.isArray(raw.completedTaskIds)
      ? Array.from(new Set(raw.completedTaskIds.filter(isPlaybookTaskId)))
      : []
    const taskBriefIds: Partial<Record<PlaybookTaskId, string>> = {}
    if (raw.taskBriefIds && typeof raw.taskBriefIds === "object" && !Array.isArray(raw.taskBriefIds)) {
      for (const [k, v] of Object.entries(raw.taskBriefIds as Record<string, unknown>)) {
        if (isPlaybookTaskId(k) && typeof v === "string" && v.trim()) {
          taskBriefIds[k] = v.trim()
        }
      }
    }
    const nameOptions = Array.isArray(raw.nameOptions)
      ? raw.nameOptions
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 48))
          .slice(0, 4)
      : []
    const customMissions: CustomPlaybookMission[] = []
    if (Array.isArray(raw.customMissions)) {
      for (const item of raw.customMissions.slice(0, 4)) {
        if (!item || typeof item !== "object") continue
        const rec = item as Record<string, unknown>
        const id = cleanOptString(rec.id, 40)
        const title = cleanOptString(rec.title, 90)
        const swarmGoal = cleanOptString(rec.swarmGoal, 280)
        const stageId =
          rec.stageId === "idea" ||
          rec.stageId === "identity" ||
          rec.stageId === "build" ||
          rec.stageId === "sell"
            ? rec.stageId
            : "idea"
        if (id && title && swarmGoal) {
          customMissions.push({
            id,
            stageId,
            title,
            description: cleanOptString(rec.description, 180) ?? "",
            swarmGoal,
            linkedBriefId: cleanOptString(rec.linkedBriefId, 80),
          })
        }
      }
    }
    const customMissionBriefIds: Record<string, string> = {}
    if (
      raw.customMissionBriefIds &&
      typeof raw.customMissionBriefIds === "object" &&
      !Array.isArray(raw.customMissionBriefIds)
    ) {
      for (const [k, v] of Object.entries(raw.customMissionBriefIds as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) {
          customMissionBriefIds[k] = v.trim()
        }
      }
    }
    return {
      companyName: cleanOptString(raw.companyName, 80),
      tagline: cleanOptString(raw.tagline, 180),
      icp: cleanOptString(raw.icp, 280),
      offer: cleanOptString(raw.offer, 280),
      pricing: cleanOptString(raw.pricing, 140),
      advantage: cleanOptString(raw.advantage, 280),
      domain: cleanOptString(raw.domain, 120),
      painPoint: cleanOptString(raw.painPoint, 260),
      biggestRisk: cleanOptString(raw.biggestRisk, 260),
      nameOptions,
      customMissions,
      completedTaskIds,
      taskBriefIds,
      customMissionBriefIds,
      updatedAt: cleanOptString(raw.updatedAt, 64),
    }
  } catch {
    return emptyPlaybookState()
  }
}

export function serializePlaybookStateToMemory(state: PlaybookPersistedState): string {
  const payload = {
    companyName: cleanOptString(state.companyName, 80),
    tagline: cleanOptString(state.tagline, 180),
    icp: cleanOptString(state.icp, 280),
    offer: cleanOptString(state.offer, 280),
    pricing: cleanOptString(state.pricing, 140),
    advantage: cleanOptString(state.advantage, 280),
    domain: cleanOptString(state.domain, 120),
    painPoint: cleanOptString(state.painPoint, 260),
    biggestRisk: cleanOptString(state.biggestRisk, 260),
    nameOptions: (state.nameOptions ?? []).slice(0, 4),
    customMissions: (state.customMissions ?? []).slice(0, 4),
    completedTaskIds: Array.from(new Set(state.completedTaskIds.filter(isPlaybookTaskId))),
    taskBriefIds: state.taskBriefIds ?? {},
    customMissionBriefIds: state.customMissionBriefIds ?? {},
    updatedAt: state.updatedAt ?? new Date().toISOString(),
  }
  const serialized = `${PLAYBOOK_MEMORY_PREFIX}${JSON.stringify(payload)}`
  return serialized.slice(0, 3990)
}

function ownerLabelFor(owner: PlaybookTaskOwner): PlaybookTaskView["ownerLabel"] {
  if (owner === "user") return "User task"
  if (owner === "agent") return "Agent task"
  return "Needs approval"
}

export function buildVenturePlaybook(input: {
  projectId: string
  name: string
  goal: string
  conversationId?: string | null
  profile: VentureProfileSnapshot
  savedState?: PlaybookPersistedState | null
  briefs?: ReadonlyArray<PlaybookBriefSummary>
  readiness?: PlaybookReadinessInput | null
}): HydratedVenturePlaybook {
  const state = input.savedState ?? emptyPlaybookState()
  const briefs = input.briefs ?? []
  const readiness = input.readiness ?? {}
  const completedSet = new Set<PlaybookTaskId>(state.completedTaskIds)

  // Auto-mark user tasks when their underlying fields are filled.
  if (state.icp && state.offer) completedSet.add("idea-workshop")
  if (state.offer && (state.pricing || input.profile.pricing)) completedSet.add("offer-and-pricing")
  if (state.companyName) completedSet.add("company-name")

  // Auto-mark readiness-backed approval tasks when connections are live.
  if (readiness.githubReady && readiness.dinghyReady) completedSet.add("company-kit")
  if (readiness.commerceReady) completedSet.add("revenue-rail")

  const briefById = new Map<string, PlaybookBriefSummary>()
  for (const b of briefs) {
    briefById.set(b.id, b)
  }

  const tasksByStage = new Map<PlaybookStageId, PlaybookTaskView[]>()
  for (const meta of PLAYBOOK_STAGES_META) {
    tasksByStage.set(meta.id, [])
  }

  for (const bp of PLAYBOOK_TASKS_BLUEPRINT) {
    const linkedBriefId = state.taskBriefIds[bp.id] ?? null
    const linkedBrief = linkedBriefId ? (briefById.get(linkedBriefId) ?? null) : null

    let status: PlaybookTaskStatus = "ready"
    if (completedSet.has(bp.id) || linkedBrief?.state === "succeeded") {
      status = "done"
    } else if (
      linkedBrief &&
      (linkedBrief.state === "proposed" || linkedBrief.state === "approved" || linkedBrief.state === "running")
    ) {
      status = "in_progress"
    }

    const view: PlaybookTaskView = {
      id: bp.id,
      stageId: bp.stageId,
      title: bp.title,
      description: bp.description,
      owner: bp.owner,
      ownerLabel: ownerLabelFor(bp.owner),
      status,
      ctaLabel:
        status === "in_progress" && linkedBrief
          ? linkedBrief.state === "proposed"
            ? "Review draft"
            : "View swarm"
          : status === "done"
            ? bp.owner === "user"
              ? "Edit"
              : bp.owner === "agent"
                ? "Run again"
                : "Configured"
            : bp.ctaLabel,
      linkedBriefId: linkedBrief?.id ?? null,
      linkedBriefState: linkedBrief?.state ?? null,
      href: bp.href,
    }
    tasksByStage.get(bp.stageId)!.push(view)
  }

  let firstIncompleteStage: PlaybookStageId | null = null
  const rawStages = PLAYBOOK_STAGES_META.map((meta) => {
    const tasks = tasksByStage.get(meta.id) ?? []
    const completedCount = tasks.filter((t) => t.status === "done").length
    const allDone = tasks.length > 0 && completedCount === tasks.length
    if (!allDone && !firstIncompleteStage) {
      firstIncompleteStage = meta.id
    }
    return {
      ...meta,
      completedCount,
      totalCount: tasks.length,
      tasks,
      allDone,
    }
  })

  const currentStageId: PlaybookStageId = firstIncompleteStage ?? "sell"

  const stages: PlaybookStageView[] = rawStages.map((s) => ({
    id: s.id,
    index: s.index,
    label: s.label,
    shortLabel: s.shortLabel,
    description: s.description,
    completedCount: s.completedCount,
    totalCount: s.totalCount,
    status: s.allDone ? "done" : s.id === currentStageId ? "active" : "upcoming",
    tasks: s.tasks,
  }))

  const completedCount = stages.reduce((acc, s) => acc + s.completedCount, 0)
  const totalCount = stages.reduce((acc, s) => acc + s.totalCount, 0)

  const currentStage = stages.find((s) => s.id === currentStageId)
  const recommendedTask =
    currentStage?.tasks.find((t) => t.status === "ready") ??
    currentStage?.tasks.find((t) => t.status === "in_progress") ??
    stages.flatMap((s) => s.tasks).find((t) => t.status !== "done") ??
    null

  const displayName = state.companyName || input.name
  const positioningSummary = state.icp
    ? state.icp
    : input.profile.customer
      ? `Targeting ${input.profile.customer}`
      : "Not locked yet"

  const identity: IdentityCheckItem[] = [
    {
      id: "name",
      label: "Company name",
      value: state.companyName ? state.companyName : `${input.name} (working title)`,
      ready: Boolean(state.companyName),
    },
    {
      id: "positioning",
      label: "ICP & offer",
      value: state.offer ? state.offer : positioningSummary,
      ready: Boolean(state.icp && state.offer),
    },
    {
      id: "domain",
      label: "Domain",
      value: state.domain ? state.domain : "Not chosen",
      ready: Boolean(state.domain),
    },
    {
      id: "repo",
      label: "GitHub repo",
      value: readiness.githubReady ? (readiness.githubRepo || "Connected") : "Not connected",
      ready: Boolean(readiness.githubReady),
      href: "/settings",
    },
    {
      id: "revenue",
      label: "USDC rail",
      value: readiness.commerceReady ? "x402 / Commerce ready" : "Connect wallet",
      ready: Boolean(readiness.commerceReady),
      href: "/settings",
    },
    {
      id: "messaging",
      label: "Dinghy iMessage",
      value: readiness.dinghyReady ? "Paired" : "Optional pair",
      ready: Boolean(readiness.dinghyReady),
      href: "/settings",
    },
  ]

  return {
    projectId: input.projectId,
    name: displayName,
    goal: input.goal,
    conversationId: input.conversationId ?? null,
    profile: input.profile,
    state,
    stages,
    identity,
    completedCount,
    totalCount,
    currentStageId,
    recommendedTaskId: recommendedTask?.id ?? null,
  }
}

export function buildIdeaWorkshopPrompt(input: {
  name: string
  goal: string
  profile: VentureProfileSnapshot
  state?: PlaybookPersistedState | null
}): string {
  const s = input.state
  const lines = [
    `Help me iron out and pressure-test this venture idea before we build:`,
    `Venture: ${s?.companyName || input.name}`,
    `Goal: ${input.goal}`,
  ]
  if (s?.icp || input.profile.customer) {
    lines.push(`Current ICP hypothesis: ${s?.icp || input.profile.customer}`)
  }
  if (s?.offer || input.profile.pricing) {
    lines.push(`Offer / pricing so far: ${[s?.offer, s?.pricing || input.profile.pricing].filter(Boolean).join(" — ")}`)
  }
  if (s?.advantage) {
    lines.push(`Unfair advantage hypothesis: ${s.advantage}`)
  }
  if (input.profile.acquisition) {
    lines.push(`Acquisition path: ${input.profile.acquisition}`)
  }
  lines.push(
    "",
    "Act as my sharp co-founder. Ask me 3 pointed questions to stress-test the ICP, week-1 paid wedge, and biggest distribution or regulatory risk — and propose a concrete 1-page positioning thesis I can approve.",
  )
  return lines.join("\n")
}

export function buildPlaybookSwarmGoal(
  taskId: PlaybookTaskId,
  input: {
    name: string
    goal: string
    profile: VentureProfileSnapshot
    state?: PlaybookPersistedState | null
  },
): string {
  const label = input.state?.companyName || input.name
  const icp = input.state?.icp || input.profile.customer || "early-stage target buyers"
  const offer = input.state?.offer || input.goal
  const pricing = input.state?.pricing || input.profile.pricing || "lean starter pricing in USDC"

  switch (taskId) {
    case "market-teardown":
      return `Competitor & market teardown for "${label}" (${input.goal}): map top 5 live alternatives, real pricing, weaknesses for ${icp}, and our sharpest switching wedge.`
    case "brand-and-domain":
      return `Brand, naming & domain spec for "${label}" (${input.goal}): propose 5 sharp company names with domain/handle angles, positioning pillars, and copy guidelines for ${icp}.`
    case "mvp-spec":
      return `MVP technical architecture & 48-hour build spec for "${label}" (${offer}): define the <5-step user loop, core stack, and USDC checkout (${pricing}) via MoonPay Commerce or x402.`
    case "landing-page":
      return `Design & build a conversion-ready landing page mockup (using render_html_preview) for "${label}" targeting ${icp} with clear offer (${offer}), pricing (${pricing}), and CTA.`
    case "icp-outreach-list":
      return `Build a first-25 ICP outreach plan for "${label}" targeting ${icp}: identify real communities, buyer cohorts, and 3 personalized outreach templates (planning only, do not send).`
    case "launch-channels":
      return `Draft a Day-1 to Day-7 launch & distribution playbook for "${label}" (${offer}) targeting ${icp}: 3 ranked acquisition experiments and launch post drafts.`
    default:
      return `Launch execution brief for "${label}": ${input.goal}`
  }
}

export function quickDispatchSuggestions(input: {
  name: string
  goal: string
  state?: PlaybookPersistedState | null
}): Array<{ taskId: PlaybookTaskId; label: string }> {
  const short = (input.state?.companyName || input.name || "this venture").slice(0, 28)
  return [
    { taskId: "market-teardown", label: `Teardown competitors for ${short}` },
    { taskId: "mvp-spec", label: `Draft 48h MVP spec` },
    { taskId: "icp-outreach-list", label: `Build first-25 ICP outreach plan` },
  ]
}
