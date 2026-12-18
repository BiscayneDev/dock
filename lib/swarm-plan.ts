/**
 * Swarm planning: turn a one-sentence goal into the smallest specialist set that can
 * actually answer it. Pure module — no runtime imports, no I/O.
 *
 * The old composer gave every goal the same four prompts (research, build, growth, ops).
 * A bugfix does not need a growth plan; a pricing question does not need an MVP spec.
 * Planning is deterministic and inspectable — no model call at compose time.
 *
 * Scoring, not first-match: "research competitor pricing" is research (2 signals) even
 * though it mentions pricing (1 signal). Ties fall to the more specific archetype.
 */

export type SwarmSpecialistKey = "scout" | "builder" | "deal-flow" | "baron"

export type SwarmArchetype = "fix" | "landing_sync" | "launch" | "ops" | "growth" | "research" | "build" | "venture"

export interface SwarmPlan {
  archetype: SwarmArchetype
  keys: SwarmSpecialistKey[]
  /**
   * Dependency waves. The researcher (scout) runs first; every other specialist receives the
   * research as upstream context and runs in the second wave.
   */
  waves: SwarmSpecialistKey[][]
  /** Short, user-facing reason shown in the brief. */
  rationale: string
}

interface ArchetypeRule {
  archetype: Exclude<SwarmArchetype, "venture">
  keys: SwarmSpecialistKey[]
  waves?: SwarmSpecialistKey[][]
  rationale: string
  keywords: string[]
}

// Order is the tie-breaker: more specific intents come first.
const RULES: ArchetypeRule[] = [
  {
    archetype: "fix",
    keys: ["builder"],
    rationale: "A defect to repair: one build agent, no market or growth work.",
    keywords: ["fix", "fixing", "bug", "bugs", "broken", "crash", "crashes", "regression", "hotfix", "failing", "failure", "error", "errors", "stack trace", "patch", "revert"],
  },
  {
    archetype: "landing_sync",
    keys: ["builder", "deal-flow"],
    waves: [["builder"], ["deal-flow"]],
    rationale: "A product-to-landing sync: builder audits shipped code first, then design crafts the updated page.",
    keywords: ["landing page", "sync landing", "update landing", "marketing page", "marketing site", "homepage sync", "release page"],
  },
  {
    archetype: "launch",
    keys: ["scout", "builder", "deal-flow", "baron"],
    rationale: "A launch: research, build, distribution and economics run in parallel.",
    keywords: ["launch", "launching", "go to market", "go-to-market", "gtm", "waitlist", "pre-launch", "prelaunch"],
  },
  {
    archetype: "ops",
    keys: ["baron", "scout"],
    rationale: "Economics and risk: benchmark the market, then price and gate spend.",
    keywords: ["pricing", "price", "unit economics", "margin", "margins", "cost", "costs", "burn", "runway", "compliance", "budget", "invoice", "billing", "churn"],
  },
  {
    archetype: "growth",
    keys: ["deal-flow", "scout"],
    rationale: "Distribution: find where the buyers are, then build the outreach playbook.",
    keywords: ["customer", "customers", "growth", "distribution", "outreach", "marketing", "acquisition", "sales", "demand", "positioning", "channel", "channels"],
  },
  {
    archetype: "research",
    keys: ["scout", "baron"],
    rationale: "A research question: gather live evidence, then test whether it is worth it.",
    keywords: ["research", "analyze", "analyse", "analysis", "competitor", "competitors", "competitive", "market", "landscape", "evaluate", "compare", "thesis", "diligence", "survey"],
  },
  {
    archetype: "build",
    keys: ["builder", "scout", "baron"],
    rationale: "A product to ship: scope the build, check the market, keep the cost honest.",
    keywords: ["build", "ship", "mvp", "prototype", "implement", "feature", "app", "api", "sdk", "integration", "refactor", "migrate", "architecture", "database"],
  },
]

export const VENTURE_PLAN: SwarmPlan = {
  archetype: "venture",
  keys: ["scout", "builder", "deal-flow", "baron"],
  waves: [["scout"], ["builder", "deal-flow", "baron"]],
  rationale: "A company-level goal: the full four-specialist venture sweep.",
}

/** Scout is the research root; the remaining specialists run after it. No scout means one parallel wave. */
function wavesFor(keys: SwarmSpecialistKey[]): SwarmSpecialistKey[][] {
  if (!keys.includes("scout")) return [[...keys]]
  const rest = keys.filter((key) => key !== "scout")
  return rest.length > 0 ? [["scout"], rest] : [["scout"]]
}

function clonePlan(plan: SwarmPlan): SwarmPlan {
  return {
    archetype: plan.archetype,
    keys: [...plan.keys],
    waves: plan.waves.map((wave) => [...wave]),
    rationale: plan.rationale,
  }
}

export const ARCHETYPE_LABEL: Record<SwarmArchetype, string> = {
  fix: "Repair",
  landing_sync: "Landing Sync",
  launch: "Launch",
  ops: "Economics",
  growth: "Distribution",
  research: "Research",
  build: "Build",
  venture: "Venture",
}

function keywordHits(text: string, keywords: string[]): number {
  let hits = 0
  for (const keyword of keywords) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
    if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) hits += 1
  }
  return hits
}

/** Deterministic plan for a goal. Never returns zero specialists. */
export function planSwarm(goal: string): SwarmPlan {
  const text = typeof goal === "string" ? goal.trim().replace(/\s+/g, " ") : ""
  if (!text) return clonePlan(VENTURE_PLAN)

  let best: { rule: ArchetypeRule; score: number } | null = null
  for (const rule of RULES) {
    const score = keywordHits(text, rule.keywords)
    if (score > 0 && (!best || score > best.score)) best = { rule, score }
  }
  if (!best) return clonePlan(VENTURE_PLAN)
  const keys = [...best.rule.keys]
  const waves = best.rule.waves ? best.rule.waves.map((w) => [...w]) : wavesFor(keys)
  return { archetype: best.rule.archetype, keys, waves, rationale: best.rule.rationale }
}
