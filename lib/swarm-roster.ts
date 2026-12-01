/**
 * Pure swarm roster domain logic (zero runtime imports so Node's native test
 * runner can import this module directly).
 */

export interface AgentData {
  id: string
  name: string
  emoji: string
  role: string
  accent: string
  description: string
  tags: string[]
  isChief?: boolean
  budget?: number
  dbId?: string
  monogram?: string
  runtimeAgent?: string
  agentRowId?: string
}

export interface SwarmSpecialistTemplate {
  runtimeAgent: string
  displayName: string
  monogram: string
  role: string
  persona: string
  budget: number
  tags: string[]
}

export interface SeedSubagentRow {
  kind: "subagent"
  display_name: string
  role: string
  persona: string
  runtime_agent: string
  config: {
    budget: number
    tags: string[]
    monogram: string
  }
}

export interface AgentRowInput {
  id: string
  kind: string
  display_name: string
  role: string
  persona: string
  runtime_agent: string
  config?: Record<string, unknown> | null
}

export interface ValidatedSubagentInput {
  displayName: string
  role: string
  persona: string
  budget: number | undefined
  tags: string[]
}

export type SubagentValidationResult =
  | { ok: true; value: ValidatedSubagentInput }
  | { ok: false; error: string }

export const DEFAULT_SWARM_SPECIALISTS: ReadonlyArray<SwarmSpecialistTemplate> = [
  {
    runtimeAgent: "scout",
    displayName: "Researcher",
    monogram: "RS",
    role: "Market & competitor intelligence",
    persona:
      "Primary-source intelligence lead. Prioritize official docs, pricing pages, changelogs, public repos, and dated primary threads over secondary SEO blogs. Ground every claim with a verbatim https:// URL, check date, concrete numbers, and the top contrarian risk; never fabricate sources.",
    budget: 25,
    tags: ["research", "web", "intel"],
  },
  {
    runtimeAgent: "builder",
    displayName: "Builder",
    monogram: "BD",
    role: "Product & engineering specs",
    persona:
      "Chief-engineer caliber builder. Inspect real repository files before referencing paths or APIs, propose minimal surgical multi-file PR edits, enforce tenant/auth isolation and idempotent migrations, and state exact test and build verification gates with zero placeholder stubs or emoji.",
    budget: 50,
    tags: ["engineering", "product", "specs"],
  },
  {
    runtimeAgent: "deal-flow",
    displayName: "Growth",
    monogram: "GR",
    role: "Distribution, positioning & design critique",
    persona:
      "Anti-slop positioning, copy, and UX critic. Enforce sharp human voice (ban generic AI cliches), asymmetric editorial hierarchy, zero decorative emoji, and P0/P1/P2 defect grading paired with concrete conversion experiments and owner-gated outreach drafts.",
    budget: 25,
    tags: ["growth", "gtm", "outreach"],
  },
  {
    runtimeAgent: "baron",
    displayName: "Operations",
    monogram: "OP",
    role: "Pricing, unit economics & guardrails",
    persona:
      "Unit-economics and treasury lead. Quantify margins, COGS per run, and CAC payback in concrete USD tables; model USDC checkout via MoonPay Commerce and Solana/Base x402 (never Stripe); enforce hard spend ceilings and human confirmation gates.",
    budget: 20,
    tags: ["ops", "pricing", "treasury"],
  },
]

const DISPLAY_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 '\-]{1,23}$/
const RESERVED_KEYS = new Set(["unassigned", "system", "dock"])

const FALLBACK_DISPLAY_NAMES: Record<string, ReadonlyArray<string>> = {
  scout: ["Research", "Market Research", "Intel Lead"],
  builder: ["Product Builder", "Engineering", "Tech Lead"],
  "deal-flow": ["Growth Lead", "Distribution", "GTM Lead"],
  baron: ["Ops Lead", "Finance Ops", "Treasury Ops"],
}

function pickCollisionSafeDisplayName(
  spec: SwarmSpecialistTemplate,
  takenLowerNames: Set<string>,
): string {
  const candidates = [
    spec.displayName,
    ...(FALLBACK_DISPLAY_NAMES[spec.runtimeAgent] ?? []),
  ]
  for (const candidate of candidates) {
    const trimmed = candidate.trim().slice(0, 24)
    if (
      DISPLAY_NAME_PATTERN.test(trimmed) &&
      !RESERVED_KEYS.has(trimmed.toLowerCase()) &&
      !takenLowerNames.has(trimmed.toLowerCase())
    ) {
      takenLowerNames.add(trimmed.toLowerCase())
      return trimmed
    }
  }

  for (let n = 2; n < 100; n += 1) {
    const suffix = ` ${n}`
    const prefix = spec.displayName.slice(0, 24 - suffix.length).trim()
    const fallback = `${prefix}${suffix}`
    if (!takenLowerNames.has(fallback.toLowerCase())) {
      takenLowerNames.add(fallback.toLowerCase())
      return fallback
    }
  }

  return spec.displayName
}

export function missingSpecialistsToSeed(
  existing: ReadonlyArray<{ kind: string; display_name: string; runtime_agent: string }>,
  force = false,
): SeedSubagentRow[] {
  if (!force) {
    const hasChief = existing.some((r) => r.kind === "chief_of_staff")
    const subagentCount = existing.filter((r) => r.kind === "subagent").length
    if (!hasChief || subagentCount > 0) {
      return []
    }
  }

  const existingRuntimeKeys = new Set(
    existing.map((r) => r.runtime_agent.trim().toLowerCase()),
  )
  const takenLowerNames = new Set(
    existing.map((r) => r.display_name.trim().toLowerCase()),
  )

  const missing = DEFAULT_SWARM_SPECIALISTS.filter(
    (spec) => !existingRuntimeKeys.has(spec.runtimeAgent.toLowerCase()),
  )

  return missing.map((spec) => ({
    kind: "subagent",
    display_name: pickCollisionSafeDisplayName(spec, takenLowerNames),
    role: spec.role,
    persona: spec.persona,
    runtime_agent: spec.runtimeAgent,
    config: {
      budget: spec.budget,
      tags: [...spec.tags],
      monogram: spec.monogram,
    },
  }))
}

export function slugifyRuntimeKey(
  name: string,
  takenKeys: ReadonlySet<string>,
): string {
  const blocked = new Set<string>(RESERVED_KEYS)
  for (const key of takenKeys) {
    blocked.add(key.trim().toLowerCase())
  }

  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

  if (base.length === 1) {
    base = `agent-${base}`
  } else if (base.length < 2) {
    base = "agent"
  }

  if (base.length > 32) {
    base = base.slice(0, 32).replace(/-+$/g, "")
    if (base.length < 2) base = "agent"
  }

  if (RESERVED_KEYS.has(base)) {
    base = `custom-${base}`
  }

  if (!blocked.has(base)) {
    return base
  }

  for (let n = 2; n < 10_000; n += 1) {
    const suffix = `-${n}`
    const maxBaseLen = 32 - suffix.length
    const trimmedBase = base.slice(0, maxBaseLen).replace(/-+$/g, "") || "ag"
    const candidate = `${trimmedBase}${suffix}`
    if (!blocked.has(candidate)) {
      return candidate
    }
  }

  return `agent-${Date.now().toString(36).slice(-6)}`
}

export function validateSubagentInput(input: {
  name?: unknown
  role?: unknown
  description?: unknown
  persona?: unknown
  budget?: unknown
  tags?: unknown
}): SubagentValidationResult {
  const rawName = typeof input.name === "string" ? input.name.trim() : ""
  if (!DISPLAY_NAME_PATTERN.test(rawName)) {
    return {
      ok: false,
      error:
        "Use 2 to 24 letters, numbers, spaces, hyphens or apostrophes, starting with a letter.",
    }
  }
  if (RESERVED_KEYS.has(rawName.toLowerCase())) {
    return {
      ok: false,
      error: "That name is reserved. Pick another.",
    }
  }

  let role = ""
  if (input.role !== undefined && input.role !== null) {
    if (typeof input.role !== "string") {
      return { ok: false, error: "Role must be a string." }
    }
    role = input.role.trim()
    if (role.length > 120) {
      return { ok: false, error: "Role must be 120 characters or fewer." }
    }
  }

  const rawPersona =
    input.description !== undefined ? input.description : input.persona
  let persona = ""
  if (rawPersona !== undefined && rawPersona !== null) {
    if (typeof rawPersona !== "string") {
      return { ok: false, error: "Persona description must be a string." }
    }
    persona = rawPersona.trim()
    if (persona.length > 4000) {
      return {
        ok: false,
        error: "Persona description must be 4,000 characters or fewer.",
      }
    }
  }

  let budget: number | undefined = undefined
  if (input.budget !== undefined && input.budget !== null && input.budget !== "") {
    const parsed =
      typeof input.budget === "number"
        ? input.budget
        : typeof input.budget === "string"
          ? Number(input.budget.trim())
          : Number.NaN
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000) {
      return {
        ok: false,
        error: "Monthly budget must be a non-negative number up to 100,000.",
      }
    }
    budget = Math.round(parsed * 100) / 100
  }

  let tags: string[] = []
  if (input.tags !== undefined && input.tags !== null) {
    if (Array.isArray(input.tags)) {
      if (!input.tags.every((t) => typeof t === "string")) {
        return { ok: false, error: "Tags must be strings." }
      }
      const seen = new Set<string>()
      for (const rawTag of input.tags) {
        const cleaned = rawTag.trim().slice(0, 32)
        if (cleaned && !seen.has(cleaned.toLowerCase())) {
          seen.add(cleaned.toLowerCase())
          tags.push(cleaned)
        }
      }
    } else if (typeof input.tags === "string") {
      const seen = new Set<string>()
      for (const part of input.tags.split(",")) {
        const cleaned = part.trim().slice(0, 32)
        if (cleaned && !seen.has(cleaned.toLowerCase())) {
          seen.add(cleaned.toLowerCase())
          tags.push(cleaned)
        }
      }
    } else {
      return { ok: false, error: "Tags must be an array of strings." }
    }
    tags = tags.slice(0, 12)
  }

  return {
    ok: true,
    value: {
      displayName: rawName,
      role,
      persona,
      budget,
      tags,
    },
  }
}

export function deriveMonogram(row: {
  kind: string
  display_name: string
  runtime_agent: string
  config?: Record<string, unknown> | null
}): string {
  if (row.kind === "chief_of_staff") {
    return "CS"
  }

  const configured = row.config?.monogram
  if (typeof configured === "string") {
    const cleaned = configured.replace(/[^A-Za-z0-9]/g, "").toUpperCase()
    if (cleaned.length >= 2) {
      return cleaned.slice(0, 2)
    }
  }

  const matchedDefault = DEFAULT_SWARM_SPECIALISTS.find(
    (s) => s.runtimeAgent === row.runtime_agent,
  )
  if (matchedDefault) {
    return matchedDefault.monogram
  }

  const words = row.display_name
    .trim()
    .split(/[\s\-']+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean)

  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase()
  }
  if (words.length === 1 && words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase()
  }
  if (words.length === 1 && words[0].length === 1) {
    return `${words[0][0]}A`.toUpperCase()
  }
  return "AG"
}

export function mapAgentRowToData(row: AgentRowInput): AgentData {
  const cfg =
    row.config && typeof row.config === "object" && !Array.isArray(row.config)
      ? row.config
      : {}

  const tags = Array.isArray(cfg.tags)
    ? cfg.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : []

  const budget =
    typeof cfg.budget === "number" && Number.isFinite(cfg.budget) && cfg.budget >= 0
      ? cfg.budget
      : undefined

  const isChief = row.kind === "chief_of_staff"

  return {
    id: isChief ? row.runtime_agent : row.runtime_agent,
    dbId: row.id,
    runtimeAgent: row.runtime_agent,
    name: row.display_name,
    monogram: deriveMonogram(row),
    emoji: "",
    role: row.role,
    accent: "#ededef",
    description: row.persona,
    tags,
    isChief,
    budget,
  }
}
