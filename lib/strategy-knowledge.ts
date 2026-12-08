/**
 * Strategy → knowledge document. Pure module: no runtime imports, no I/O.
 *
 * One living document per workspace (`strategy/current`) reconciled from what the founder
 * actually told Dock: the venture profile, active rules, goals and the recent approved briefs.
 * Re-synced in place (same doc id), so the strategy never forks into versions.
 */

export interface StrategyProfileInput {
  goal?: string | null
  source?: string | null
  story?: string | null
  stage?: string | null
  direction?: string | null
  customer?: string | null
  pricing?: string | null
  payment?: string | null
  acquisition?: string | null
}

export interface StrategyGoalInput {
  title: string
  status?: string | null
  priority?: string | null
}

export interface StrategyBriefInput {
  goal: string
  state?: string | null
  summary?: string | null
  decidedAt?: string | null
}

export interface StrategyInput {
  workspaceName?: string | null
  building?: string | null
  mainGoal?: string | null
  profile?: StrategyProfileInput | null
  rules: string[]
  goals?: StrategyGoalInput[]
  briefs?: StrategyBriefInput[]
}

export interface StrategyDocSpec {
  docId: string
  path: string
  frontmatter: Record<string, unknown>
  body: string
}

const STALE_DAYS = 14
const MAX_BRIEFS = 5
const MAX_GOALS = 10

function clean(value: string | null | undefined, max = 240): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim()
  if (!text) return ""
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function line(label: string, value: string | null | undefined): string | null {
  const text = clean(value)
  return text ? `- **${label}:** ${text}` : null
}

export function buildStrategyDocSpec(input: StrategyInput, nowIso: string): StrategyDocSpec {
  const building = clean(input.building, 120) || clean(input.mainGoal, 120) || clean(input.profile?.goal, 120) || "This venture"
  const title = `Strategy: ${building}`.slice(0, 160)
  const profile = input.profile ?? {}
  const goals = (input.goals ?? []).slice(0, MAX_GOALS)
  const briefs = (input.briefs ?? []).slice(0, MAX_BRIEFS)
  const rules = (input.rules ?? []).map((rule) => clean(rule, 200)).filter(Boolean).slice(0, 12)

  const framing = [
    line("Building", input.building),
    line("Main goal", input.mainGoal),
    line("Venture goal", profile.goal),
    line("Starting point", profile.source),
    line("Origin", profile.story),
    line("Stage", profile.stage),
    line("Direction", profile.direction),
    line("First customer", profile.customer),
    line("Pricing", profile.pricing),
    line("Payment rail", profile.payment),
    line("Acquisition", profile.acquisition),
  ].filter((item): item is string => Boolean(item))

  const goalLines = goals.map(
    (goal) => `- ${clean(goal.title, 140)}${goal.status ? ` — ${clean(goal.status, 40)}` : ""}${goal.priority ? ` (${clean(goal.priority, 20)})` : ""}`,
  )

  const briefLines = briefs.map((brief) => {
    const when = brief.decidedAt ? ` _(${brief.decidedAt.slice(0, 10)})_` : ""
    const summary = clean(brief.summary, 200)
    const state = brief.state ? ` [${clean(brief.state, 24)}]` : ""
    return `- ${clean(brief.goal, 140)}${state}${when}${summary ? ` — ${summary}` : ""}`
  })

  const body = [
    `# ${title}`,
    "",
    "## Framing",
    ...(framing.length > 0 ? framing : ["- _No venture profile answers yet._"]),
    "",
    "## Operating rules",
    ...(rules.length > 0 ? rules.map((rule) => `- ${rule}`) : ["- _No explicit rules; spend and outreach still require owner approval._"]),
    "",
    "## Active goals",
    ...(goalLines.length > 0 ? goalLines : ["- _No goals recorded._"]),
    "",
    "## Recent decided briefs",
    ...(briefLines.length > 0 ? briefLines : ["- _No decided briefs yet._"]),
    "",
    "---",
    `Reconciled ${nowIso} from the workspace profile, rules, goals and brief ledger. Edits made here are overwritten on the next sync.`,
  ].join("\n")

  const staleAfter = new Date(Date.parse(nowIso) + STALE_DAYS * 86_400_000).toISOString().slice(0, 10)

  return {
    docId: "strategy/current",
    path: "strategy/current.md",
    frontmatter: {
      type: "domain",
      title,
      description: clean(`Current strategy for ${building}: goals, rules and recent decisions.`, 240),
      resource: null,
      tags: ["strategy", "living"],
      status: "active",
      timestamp: null,
      stale_after: staleAfter,
      superseded_by: null,
      generated: { by: "agent:dock-sync", at: nowIso, extensions: {} },
      verified: [],
      sources: [],
      extensions: { workspaceName: input.workspaceName ?? null },
    },
    body,
  }
}
