/**
 * Launch Swarm Brief composer.
 *
 * Pure module: ZERO runtime imports and no I/O so `node --test` loads it directly under Node 25
 * native type-stripping. Produces a `BriefProposal`-compatible proposal that starts in
 * `proposed` ($0 spent, 0 runs created until owner approval).
 */

import { detectRiskFlags } from "./briefs.ts"
import {
  composeLandingAuditWavePrompt,
  composeLandingDesignWavePrompt,
  DEFAULT_LANDING_TARGET_PATH,
  resolveLandingDesignerKey,
  validateLandingBinding,
  type LandingBinding,
} from "./landing-sync.ts"
import { planSwarm } from "./swarm-plan.ts"

export const LAUNCH_SPECIALIST_KEYS = ["scout", "builder", "deal-flow", "baron"] as const
export type LaunchSpecialistKey = (typeof LAUNCH_SPECIALIST_KEYS)[number]

export interface SpecialistRoleMeta {
  label: string
  focus: string
}

export const LAUNCH_SPECIALIST_ROLES: Record<LaunchSpecialistKey, SpecialistRoleMeta> = {
  scout: {
    label: "Researcher",
    focus: "Market & competitor intelligence",
  },
  builder: {
    label: "Builder",
    focus: "Product & engineering architecture",
  },
  "deal-flow": {
    label: "Growth",
    focus: "Distribution, positioning & first customers",
  },
  baron: {
    label: "Operations",
    focus: "Unit economics, pricing & risk guardrails",
  },
}

export const DEFAULT_SPECIALIST_ROLE_MAP: Record<LaunchSpecialistKey, string> = {
  scout: LAUNCH_SPECIALIST_ROLES.scout.label,
  builder: LAUNCH_SPECIALIST_ROLES.builder.label,
  "deal-flow": LAUNCH_SPECIALIST_ROLES["deal-flow"].label,
  baron: LAUNCH_SPECIALIST_ROLES.baron.label,
}

export const SPECIALIST_ROLE_MAP = DEFAULT_SPECIALIST_ROLE_MAP

export const LAUNCH_GOAL_MAX = 280
export const LAUNCH_CONTEXT_MAX = 1199
export const LAUNCH_PROMPT_MAX = 1500
export const LAUNCH_DELIVERABLE_MAX = 119
export const DEFAULT_LAUNCH_BUDGET_CENTS = 40
export const MIN_LAUNCH_BUDGET_CENTS = 4
export const MAX_LAUNCH_BUDGET_CENTS = 2000

export type LaunchRiskFlag = "spends_money" | "contacts_people" | "publishes_externally" | "deletes_data"

export interface LaunchAssignment {
  agentKey: string
  prompt: string
  skills: string[]
  /** Stable step id (s1..sn) used for dependency wiring. */
  id?: string
  /** Upstream step ids that must succeed first. */
  dependsOn?: string[]
  /** The run only counts as done if it stages a draft PR. */
  requiresProposal?: boolean
  /** Optional landing page repository binding attached to the design wave. */
  landingBinding?: LandingBinding
}

export interface LaunchSwarmProposal {
  goal: string
  context: string
  deliverables: string[]
  budgetCents: number
  agentKey: string
  assignments: LaunchAssignment[]
  riskFlags: LaunchRiskFlag[]
}

export interface LaunchRosterEntry {
  key: string
  displayName: string
  isChief?: boolean
}

export interface LaunchSwarmInput {
  goal: string
  source?: string | null
  story?: string | null
  stage?: string | null
  direction?: string | null
  customer?: string | null
  pricing?: string | null
  payment?: string | null
  acquisition?: string | null
  rules?: string[]
  roster?: LaunchRosterEntry[]
  budgetCents?: number
  landingBinding?: LandingBinding | null
}

function cleanField(value: string | null | undefined, maxLen = 140): string | null {
  if (typeof value !== "string") return null
  const normalized = value.trim().replace(/\s+/g, " ")
  if (!normalized || /^not set\b/i.test(normalized)) return null
  return normalized.slice(0, maxLen)
}

function clampBudget(budgetCents: number | undefined): number {
  if (typeof budgetCents !== "number" || !Number.isFinite(budgetCents)) {
    return DEFAULT_LAUNCH_BUDGET_CENTS
  }
  return Math.max(MIN_LAUNCH_BUDGET_CENTS, Math.min(MAX_LAUNCH_BUDGET_CENTS, Math.floor(budgetCents)))
}

function resolveSpecialistKeys(roster?: LaunchRosterEntry[]): Record<LaunchSpecialistKey, string> {
  const nonChiefs = Array.isArray(roster) ? roster.filter((r) => r && !r.isChief && typeof r.key === "string") : []
  const pick = (target: LaunchSpecialistKey): string => {
    const exact = nonChiefs.find((r) => r.key.trim().toLowerCase() === target)
    const key = exact?.key.trim()
    return key && /^[a-z0-9_-]{1,64}$/.test(key) ? key : target
  }
  return {
    scout: pick("scout"),
    builder: pick("builder"),
    "deal-flow": pick("deal-flow"),
    baron: pick("baron"),
  }
}

function buildContext(
  goal: string,
  fields: {
    source: string | null
    story: string | null
    stage: string | null
    direction: string | null
    customer: string | null
    pricing: string | null
    payment: string | null
    acquisition: string | null
  },
  rules: string[],
): string {
  const lines: string[] = [`Venture goal: ${goal}`]
  if (fields.source) lines.push(`Starting point: ${fields.source}`)
  if (fields.story) lines.push(`Origin: ${fields.story}`)
  if (fields.stage) lines.push(`Current stage: ${fields.stage}`)
  if (fields.direction) lines.push(`Direction: ${fields.direction}`)
  if (fields.customer) lines.push(`First paying customer: ${fields.customer}`)
  if (fields.pricing) lines.push(`Pricing model: ${fields.pricing}`)
  if (fields.payment) lines.push(`Payment rail: ${fields.payment}`)
  if (fields.acquisition) lines.push(`Acquisition channel: ${fields.acquisition}`)
  if (rules.length > 0) {
    lines.push(`Workspace rules: ${rules.join("; ")}`)
  }
  const joined = lines.join("\n")
  return joined.length <= LAUNCH_CONTEXT_MAX ? joined : `${joined.slice(0, LAUNCH_CONTEXT_MAX - 1).trimEnd()}…`
}

function clipPrompt(text: string): string {
  return text.length <= LAUNCH_PROMPT_MAX ? text : `${text.slice(0, LAUNCH_PROMPT_MAX - 1).trimEnd()}…`
}

/**
 * Composes a goal-sized Launch Swarm Brief from saved venture/workspace profile answers.
 * The specialist set comes from `planSwarm` (a bugfix gets one builder, a launch gets four).
 * Returns `null` if `goal` is empty or whitespace — never invents a goal.
 */

const FILE_EXT = /\.(tsx?|jsx?|mjs|cjs|md|json|css|scss|py|go|rs|sql|ya?ml|html)$/i

/** First "owner/repo" slug in the text. File paths ("components/work/x.tsx") never match. */
export function extractRepoSlug(text: string): string | null {
  const re = /(?<![\w./-])([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100})(?![\w/-])/g
  for (const m of text.matchAll(re)) {
    const slug = m[1].replace(/[.,;:]+$/, "")
    if (FILE_EXT.test(slug)) continue
    return slug
  }
  return null
}

/** Repo-relative file paths mentioned in the text, in order, deduped. */
export function extractFilePaths(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/(?<![\w/-])((?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|md|json|css|scss|py|go|rs|sql|ya?ml|html))(?![\w/])/g)) {
    if (!out.includes(m[1])) out.push(m[1])
  }
  return out.slice(0, 6)
}

export function composeRepoFixPrompt(input: { goal: string; story: string | null; repo: string; files: string[] }): string {
  const files = input.files.length > 0 ? input.files.map((f) => `\`${f}\``).join(", ") : null
  return clipPrompt(
    [
      `Role: Builder — repository fix in ${input.repo}.`,
      `Task: ${input.goal}`,
      input.story ? `Owner notes: ${input.story}` : "",
      files
        ? `Start by reading ${files} with github_read_file. Only open other files if those are not enough.`
        : `Use github_list_files once to find the relevant file, then read it with github_read_file.`,
      `After reading, do not browse for stylesheets, configs or tests unless the file imports something you must change; styling here may be inline classes. Your next tool call after reading should be propose_github_pr.`,
      `Make the smallest change that fixes the problem. Stage it with propose_github_pr using surgical \`edits\` (oldString/newString copied exactly from the file). Stage within your first 4 tool steps. Never merge.`,
      `Final response, short: what you changed and why, the PR title, and how the owner can verify it. No pricing, payments, or go-to-market content.`,
    ]
      .filter(Boolean)
      .join("\n"),
  )
}

export function composeLaunchSwarmBrief(input: LaunchSwarmInput): LaunchSwarmProposal | null {
  if (!input || typeof input.goal !== "string") return null
  const goal = input.goal.trim().replace(/\s+/g, " ").slice(0, LAUNCH_GOAL_MAX)
  if (!goal) return null

  const budgetCents = clampBudget(input.budgetCents)
  const keys = resolveSpecialistKeys(input.roster)

  const fields = {
    source: cleanField(input.source, 120),
    story: cleanField(input.story, 120),
    stage: cleanField(input.stage, 100),
    direction: cleanField(input.direction, 120),
    customer: cleanField(input.customer, 120),
    pricing: cleanField(input.pricing, 100),
    payment: cleanField(input.payment, 100),
    acquisition: cleanField(input.acquisition, 120),
  }

  const rules = Array.isArray(input.rules)
    ? input.rules
        .filter((r): r is string => typeof r === "string")
        .map((r) => r.trim().replace(/\s+/g, " ").slice(0, 120))
        .filter(Boolean)
        .slice(0, 8)
    : []

  const context = buildContext(goal, fields, rules)

  const customerLine = fields.customer ?? "early adopters with urgent need"
  const pricingLine = fields.pricing ?? "lean starter pricing"
  const paymentLine = fields.payment ?? "USDC checkout (MoonPay Commerce paylinks or x402 on Solana/Base)"
  const stageLine = fields.stage ?? "pre-launch"
  const acquisitionLine = fields.acquisition ?? "high-signal founder channels and niche communities"
  const sourceLine = fields.source ? `Starting point: ${fields.source}. ` : ""
  const directionLine = fields.direction ? `Direction: ${fields.direction}. ` : ""
  const rulesSummary =
    rules.length > 0
      ? rules.join("; ").slice(0, 320)
      : "No external spend, outreach, or public posting without explicit owner approval"

  const scoutPrompt = clipPrompt(
    [
      `Role: Researcher — Market & competitor intelligence for: "${goal}".`,
      `Target first customer: ${customerLine}. ${directionLine}`.trim(),
      `Use web_search and webfetch to verify real live competitors, current pricing pages, and positioning gaps. If write_deliverable is available, save the artifact as "competitor-landscape.md".`,
      `Produce concrete evidence, not generic advice:`,
      `1. Markdown table of the top 5 real alternatives (Columns: Competitor | URL | Core Offer | Live Pricing | Key Weakness for ${customerLine}).`,
      `2. Sharpest market wedge: 3 bullet checklist items explaining why ${customerLine} switches or buys now.`,
      `3. Pricing benchmark range grounded in the live alternatives you checked.`,
    ].join("\n"),
  )

  const builderPrompt = clipPrompt(
    [
      `Role: Builder — Technical & MVP execution spec for: "${goal}".`,
      `${sourceLine}Stage: ${stageLine}. Pricing: ${pricingLine}. Payment rail: ${paymentLine}.`,
      `Use web_search or webfetch if needed to confirm current SDK/protocol details (for USDC, prefer MoonPay Commerce paylinks or x402 on Solana USDC then Base USDC). If write_deliverable is available, save as "mvp-architecture.md".`,
      `Deliver a build-ready engineering spec, not vague platitudes:`,
      `1. Core user loop: numbered end-to-end flow from first visit to value delivered in <5 steps.`,
      `2. Architecture & checkout table (Columns: Layer | Concrete Choice | Responsibility) covering product core, metering/entitlements for ${pricingLine}, and payment verification via ${paymentLine}.`,
      `3. First shippable milestone checklist (6–8 concrete tasks an engineer can ship in 48 hours, plus explicit non-goals to defer).`,
    ].join("\n"),
  )

  const growthPrompt = clipPrompt(
    [
      `Role: Growth — First-10-customers distribution plan for: "${goal}".`,
      `Target customer: ${customerLine}. Current stage: ${stageLine}. Primary acquisition path: ${acquisitionLine}.`,
      `Use web_search and webfetch to pinpoint specific, real communities, directories, or distribution venues where ${customerLine} already gathers. Planning only — do NOT contact anyone or publish externally. If write_deliverable is available, save as "first-10-customers.md".`,
      `Deliver a concrete playbook:`,
      `1. Positioning angle: one-line hook + 3 proof points tailored to ${customerLine}.`,
      `2. Markdown experiment table of 3 ranked acquisition experiments tailored to ${acquisitionLine} (Columns: Channel | Exact Venue/Format | Offer/CTA | Target Metric | Effort).`,
      `3. Day-1 to Day-7 execution checklist for landing the first 10 paying customers.`,
    ].join("\n"),
  )

  const baronPrompt = clipPrompt(
    [
      `Role: Operations — Unit economics, pricing & risk guardrails for: "${goal}".`,
      `Customer: ${customerLine}. Pricing model: ${pricingLine}. Payment rail: ${paymentLine}.`,
      `Active operating rules: ${rulesSummary}.`,
      `Use web_search or webfetch if benchmark infra/API unit costs are needed. If write_deliverable is available, save as "unit-economics-guardrails.md".`,
      `Deliver concrete numbers and enforceable controls:`,
      `1. Cost floor breakdown per active customer/transaction (inference, hosting, payment/settlement fees).`,
      `2. Unit-economics table across Low / Base / Heavy usage tiers (Columns: Tier | Price | Direct Cost | Net Margin % | Break-even Volume).`,
      `3. Operating & compliance guardrail checklist enforcing spend caps, approval gates, and every active workspace rule.`,
    ].join("\n"),
  )

  const planned = planSwarm(goal)

  // Repo fixes are not venture work: one builder, a PR as the deliverable, nothing about pricing.
  const repoText = `${goal}\n${fields.story ?? ""}\n${fields.source ?? ""}`
  if (planned.archetype === "landing_sync" || input.landingBinding != null) {
    const validatedBinding =
      input.landingBinding != null ? validateLandingBinding(input.landingBinding) : null
    const slugFallback = !validatedBinding?.ok ? extractRepoSlug(repoText) : null
    const effectiveBinding: LandingBinding | null = validatedBinding?.ok
      ? validatedBinding.value
      : slugFallback
        ? {
            productRepo: slugFallback,
            landingRepo: slugFallback,
            targetPath: DEFAULT_LANDING_TARGET_PATH,
            liveUrl: null,
          }
        : null

    const designerKey = resolveLandingDesignerKey(input.roster)

    return {
      goal,
      context,
      deliverables: [
        "Capability & drift audit grounded in repository code",
        "Interactive HTML landing page artifact in Inbox ready to test and stage PR",
      ],
      budgetCents,
      agentKey: keys.builder,
      assignments: [
        {
          agentKey: keys.builder,
          prompt: composeLandingAuditWavePrompt({
            goal,
            binding: effectiveBinding,
            story: fields.story,
          }),
          skills: [],
          id: "s1",
        },
        {
          agentKey: designerKey,
          prompt: composeLandingDesignWavePrompt({
            goal,
            binding: effectiveBinding,
            customer: customerLine,
            pricing: pricingLine,
          }),
          skills: [],
          id: "s2",
          dependsOn: ["s1"],
          ...(effectiveBinding ? { landingBinding: effectiveBinding } : {}),
        },
      ],
      riskFlags: [],
    }
  }

  const repo = planned.archetype === "fix" ? extractRepoSlug(repoText) : null
  if (repo) {
    return {
      goal,
      context,
      deliverables: [`Draft PR staged in ${repo} for owner approval, with verification notes`.slice(0, LAUNCH_DELIVERABLE_MAX)],
      budgetCents,
      agentKey: keys.builder,
      assignments: [
        {
          agentKey: keys.builder,
          prompt: composeRepoFixPrompt({ goal, story: fields.story, repo, files: extractFilePaths(repoText) }),
          skills: [],
          id: "s1",
          requiresProposal: true,
        },
      ],
      riskFlags: [],
    }
  }

  const keyOrder: LaunchSpecialistKey[] = ["scout", "builder", "deal-flow", "baron"]
  const promptByKey: Record<LaunchSpecialistKey, string> = {
    scout: scoutPrompt,
    builder: builderPrompt,
    "deal-flow": growthPrompt,
    baron: baronPrompt,
  }
  const deliverableByKey: Record<LaunchSpecialistKey, string> = {
    scout: "Competitor & market matrix (top 5 live alternatives, pricing, and wedge)",
    builder: "MVP technical spec (core user loop, checkout architecture, first milestone)",
    "deal-flow": "First-10-customers distribution plan (channels, positioning, 3 experiments)",
    baron: "Unit economics & risk guardrails (cost floor, margin table, spend caps)",
  }

  const selected = keyOrder.filter((key) => (planned.keys as string[]).includes(key))
  // Stable step ids in canonical key order. Researcher is the root; every other specialist
  // depends on it when present, so the DAG runner executes research before build/growth/ops.
  const stepIdByKey = new Map<LaunchSpecialistKey, string>(
    selected.map((key, index) => [key, `s${index + 1}`]),
  )
  const scoutStepId = stepIdByKey.get("scout")
  const assignments: LaunchAssignment[] = selected.map((key, index) => {
    const assignment: LaunchAssignment = {
      agentKey: keys[key],
      prompt: promptByKey[key],
      skills: [],
      id: `s${index + 1}`,
    }
    if (scoutStepId && key !== "scout") assignment.dependsOn = [scoutStepId]
    return assignment
  })

  const deliverables = selected.map((key) => deliverableByKey[key].slice(0, LAUNCH_DELIVERABLE_MAX))

  return {
    goal,
    context,
    deliverables,
    budgetCents,
    agentKey: assignments[0].agentKey,
    assignments,
    riskFlags: [],
  }
}

export interface ScopedJob {
  agentKey: string
  prompt: string
}

export interface ScopedSwarmInput {
  goal: string
  context?: string
  assignments: ScopedJob[]
  roster: LaunchRosterEntry[]
  chiefKey: string
  budgetCents: number
  maxBudgetCents: number
}

export function validScopedTeam(
  assignments: Array<{ agentKey: string | null; prompt: string }>,
  roster: LaunchRosterEntry[],
  chiefKey: string,
  budgetCents: number,
  maxBudgetCents: number,
): boolean {
  if (!Array.isArray(assignments) || assignments.length < 1 || assignments.length > 4 || !Array.isArray(roster)) return false
  // Approval divides the total into equal shares with a one-cent floor per run.
  if (!Number.isSafeInteger(maxBudgetCents) || !Number.isSafeInteger(budgetCents) ||
      budgetCents < assignments.length || budgetCents > maxBudgetCents) return false
  const seen = new Set<string>()
  for (const job of assignments) {
    const key = job?.agentKey
    if (typeof key !== "string" || !/^[a-z0-9_-]{1,64}$/.test(key) || key === chiefKey || seen.has(key)) return false
    const matches = roster.filter(r => r?.key === key)
    if (matches.length !== 1 || matches[0].isChief) return false
    if (typeof job.prompt !== "string" || !job.prompt.trim() || job.prompt.length > LAUNCH_PROMPT_MAX) return false
    seen.add(key)
  }
  return true
}

/** Workers see their assignment, not the conversation or the shared brief. */
export function composeScopedSwarmBrief(input: ScopedSwarmInput): LaunchSwarmProposal | null {
  if (!input || typeof input.goal !== "string" || (input.context !== undefined && typeof input.context !== "string")) return null
  const goal = input.goal.trim()
  const context = input.context?.trim() ?? ""
  if (!goal || goal.length > LAUNCH_GOAL_MAX || context.length > LAUNCH_CONTEXT_MAX) return null
  if (!validScopedTeam(input.assignments, input.roster, input.chiefKey, input.budgetCents, input.maxBudgetCents)) return null
  const assignments = input.assignments.map(({ agentKey, prompt }, index) => ({
    agentKey,
    id: `s${index + 1}`,
    skills: [],
    prompt: [`Goal: ${goal}`, context && `Context: ${context}`, `Task: ${prompt.trim()}`].filter(Boolean).join("\n"),
  }))
  if (assignments.some(a => a.prompt.length > LAUNCH_PROMPT_MAX)) return null
  return {
    goal,
    context,
    budgetCents: input.budgetCents,
    agentKey: assignments[0].agentKey,
    assignments,
    deliverables: input.assignments.map(a => a.prompt.trim().slice(0, LAUNCH_DELIVERABLE_MAX)),
    riskFlags: detectRiskFlags(assignments.map(a => a.prompt).join("\n")),
  }
}
