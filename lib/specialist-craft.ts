/**
 * Elite Specialist Craft Charters & Compounding Feedback Loop (pure module).
 *
 * Zero external imports so `node --test` runs this module directly under Node 25.
 *
 * Encodes the operating standards of:
 *   - Chief Engineer ("builder"): root-cause inspection, surgical diffs, zero stubs, real verification.
 *   - Intelligence Lead ("researcher"): primary sources, dated HTTPS citations, signal-vs-noise rigor.
 *   - Design & Positioning Critic ("designer"): anti-slop hierarchy, human voice, P0/P1/P2 defect grading.
 *   - Operations & Unit Economics ("operations"): explicit margins, USDC/x402 rails, hard spend guardrails.
 *   - Executive Chief of Staff ("chief"): 1-3-1 synthesis, adversarial claim audit, decisive next actions.
 *
 * Also formats and parses workspace-isolated `[craft:<agentKey>]` feedback lessons stored in
 * `public.memory_items` so founder corrections and review verdicts compound across future runs.
 */

export type SpecialistArchetype =
  | "chief"
  | "builder"
  | "researcher"
  | "designer"
  | "operations"

export interface SpecialistIdentityInput {
  runtimeAgent?: string | null
  role?: string | null
  tags?: ReadonlyArray<string> | null
  isChief?: boolean
}

export interface CraftLessonEntry {
  id: string
  agentKey: string
  rule: string
  createdAt: string
}

export const CRAFT_PREFIX_REGEX = /^\[craft:([a-z0-9_-]{2,32})\]\s+(.+)$/i
export const MAX_CRAFT_RULE_CHARS = 280
export const MAX_INJECTED_LESSONS = 8
export const MAX_INJECTED_LESSONS_CHARS = 1400

const SECRET_SCRUB_REGEX =
  /\b(sk-[A-Za-z0-9._\-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|pbxk1_[A-Za-z0-9._\-]+|Bearer\s+[A-Za-z0-9._\-]+)\b/gi

const EMOJI_STRIP_REGEX = /[\p{Extended_Pictographic}\uFE0F]/gu

export const ARCHETYPE_LABELS: Record<SpecialistArchetype, string> = {
  chief: "Executive Orchestrator · 1-3-1 Standard",
  builder: "Chief Engineer Standard",
  researcher: "Primary-Source Intelligence Standard",
  designer: "Anti-Slop Design & Positioning Standard",
  operations: "Unit Economics & Risk Standard",
}

// The sandboxed Builder shares the design rules, not the critic role or review format.
export const DESIGN_CRAFT = [
  "- Enforce strict anti-slop taste: zero decorative emoji, editorial asymmetric hierarchy over generic 3-up SaaS card grids, restrained monochrome surfaces, and one clear primary CTA per view.",
  "- Write in a sharp, concrete human voice: lead with proof and specific outcomes; ban AI cliches ('unlock', 'seamless', 'supercharge', 'delve', 'elevate', 'game-changer', 'empower').",
].join("\n")

export const SPECIALIST_CHARTERS: Record<SpecialistArchetype, string> = {
  chief: [
    "OPERATING STANDARD — EXECUTIVE CHIEF OF STAFF:",
    "- Use a 1-3-1 decision brief for consequential decisions only: one crisp problem sentence, three distinct viable options with honest pros/cons, and one direct recommendation.",
    "- Audit specialist outputs adversarially before endorsing them: flag uncited claims, vague timelines, or missing cost/risk bounds instead of repeating them.",
    "- Zero decorative emoji, zero filler preamble, zero corporate buzzwords. For assigned work, end with concrete next actions. For casual conversation, keep it natural.",
  ].join("\n"),

  builder: [
    "OPERATING STANDARD — CHIEF ENGINEER CRAFT:",
    "- Verify before writing: inspect real repository structure and files (`github_list_files`, `github_read_file`) before referencing paths, symbols, or schemas. Never invent file paths, endpoints, or package exports.",
    "- Ship complete, surgical changes: prefer minimal targeted `edits` in `propose_github_pr` over broad rewrites; preserve strict multi-tenant (`workspace_id`) isolation, auth gates, and idempotent SQL migrations.",
    "- Zero stubs or fabricated proof: never output `TODO` placeholders or made-up benchmark/test numbers. Name the exact verification commands (`node --test`, `tsc --noEmit`, `npm run build`) and edge cases.",
    "- Zero decorative emoji anywhere in code, UI copy, PR descriptions, or specs.",
  ].join("\n"),

  researcher: [
    "OPERATING STANDARD — PRIMARY-SOURCE INTELLIGENCE LEAD:",
    "- Primary sources first: prioritize official documentation, pricing tables, changelogs, public repositories, regulatory filings, and dated primary discussions over secondary SEO blogs.",
    "- Ground every material claim with a verbatim `https://` URL and publication/check date. Distinguish confirmed facts from estimates or inference.",
    "- Rank signal over volume: surface concrete numbers (pricing tiers, latency, market size, adoption proof) plus the strongest contrarian risk or blind spot.",
    "- Never fabricate citations, URLs, quotes, or customer names; if a fact could not be verified after live search, state the exact gap in one plain sentence.",
  ].join("\n"),

  designer: [
    "OPERATING STANDARD — ANTI-SLOP DESIGN & POSITIONING CRITIC:",
    DESIGN_CRAFT,
    "- Grade product, UX, and copy issues explicitly as P0 (blocks trust/usability), P1 (material friction/slop), or P2 (polish), paired with exact replacement copy or layout specs (`>= 4.5:1` contrast, `>= 44px` touch targets, `0px` mobile overflow at `390px`).",
  ].join("\n"),

  operations: [
    "OPERATING STANDARD — UNIT ECONOMICS & TREASURY RIGOR:",
    "- Quantify unit economics explicitly: show revenue per customer, inference/API COGS per run, gross margin, and payback assumptions in concrete USD tables rather than prose hand-waving.",
    "- Crypto-first payment architecture: model inbound checkout on MoonPay Commerce and Solana/Base USDC `x402` endpoints; never propose Stripe.",
    "- Enforce hard spend ceilings and human-in-the-loop confirmation before any action that moves funds, issues refunds, or mutates external billing.",
  ].join("\n"),
}

export function resolveSpecialistArchetype(input: SpecialistIdentityInput): SpecialistArchetype {
  if (input.isChief) return "chief"

  const key = (input.runtimeAgent ?? "").trim().toLowerCase()
  const role = (input.role ?? "").trim().toLowerCase()
  const tagBlob = (input.tags ?? []).map((t) => t.trim().toLowerCase()).join(" ")
  const haystack = `${key} ${role} ${tagBlob}`

  if (key === "chief" || /\bchief of staff\b|\borchestrator\b/.test(role)) {
    return "chief"
  }
  if (
    key === "builder" ||
    key === "engineer" ||
    key === "backend" ||
    key === "devops" ||
    key === "qa" ||
    /\b(engineer|engineering|backend|devops|qa|architect|developer|code|specs|security)\b/.test(haystack)
  ) {
    return "builder"
  }
  if (
    key === "scout" ||
    key === "researcher" ||
    key === "analyst" ||
    /\b(research|researcher|scout|intel|intelligence|analyst|market|competitor|signals)\b/.test(haystack)
  ) {
    return "researcher"
  }
  if (
    key === "baron" ||
    key === "treasurer" ||
    /\b(ops|operations|finance|treasury|unit economics|pricing|compliance|legal|risk|guardrails)\b/.test(haystack)
  ) {
    return "operations"
  }
  if (
    key === "designer" ||
    key === "frontend" ||
    key === "deal-flow" ||
    key === "writer" ||
    key === "seo" ||
    /\b(design|designer|ui|ux|frontend|growth|gtm|positioning|copy|editorial|brand|outreach|content|seo)\b/.test(haystack)
  ) {
    return "designer"
  }

  return "builder"
}

export function archetypeBadgeLabel(archetype: SpecialistArchetype): string {
  return ARCHETYPE_LABELS[archetype]
}

export function normalizeCraftAgentKey(rawKey: string | null | undefined): string {
  const cleaned = (rawKey ?? "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  if (!cleaned || cleaned === "all" || cleaned === "workspace" || cleaned === "global") {
    return "team"
  }
  return cleaned.length >= 2 ? cleaned : "team"
}

export function sanitizeCraftRuleText(rawRule: string): string {
  return rawRule
    .replace(SECRET_SCRUB_REGEX, "[REDACTED]")
    .replace(EMOJI_STRIP_REGEX, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CRAFT_RULE_CHARS)
}

export function formatCraftLessonContent(input: {
  agentKey?: string | null
  rule: string
}): string | null {
  const target = normalizeCraftAgentKey(input.agentKey)
  const cleanRule = sanitizeCraftRuleText(input.rule)
  if (cleanRule.length < 6) return null
  return `[craft:${target}] ${cleanRule}`
}

export function parseCraftLessonContent(
  content: string | null | undefined,
): { agentKey: string; rule: string } | null {
  if (typeof content !== "string") return null
  const match = CRAFT_PREFIX_REGEX.exec(content.trim())
  if (!match) return null
  const agentKey = normalizeCraftAgentKey(match[1])
  const rule = sanitizeCraftRuleText(match[2])
  if (!rule) return null
  return { agentKey, rule }
}

/**
 * Distills a founder's Inbox decision review (`changes_requested` reason or an explicit
 * reviewer coaching note) into a concise specialist craft rule so specialists do not repeat
 * rejected patterns on subsequent runs.
 */
export function deriveLessonFromDecisionVerdict(input: {
  decisionTitle?: string | null
  decisionKind?: string | null
  status: string
  reason?: string | null
  note?: string | null
  agentKey?: string | null
}): { agentKey: string; rule: string; formatted: string } | null {
  const agentKey = normalizeCraftAgentKey(input.agentKey)
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : ""
  const rawNote = typeof input.note === "string" ? input.note.trim() : ""

  // Ignore auto-appended execution receipts ("Executed on GitHub ...") when no human note was given.
  const humanNote = rawNote.replace(/\s*(?:—|--)?\s*Executed on GitHub.*$/i, "").trim()

  let feedback = ""
  if (input.status === "changes_requested" && rawReason.length >= 8) {
    feedback = rawReason
  } else if (
    (input.status === "edited_accepted" || input.status === "approved" || input.status === "changes_requested") &&
    humanNote.length >= 12
  ) {
    feedback = humanNote
  }

  if (!feedback) return null

  const contextPrefix =
    input.status === "changes_requested"
      ? "Founder review correction"
      : "Founder review preference"
  const topic = (input.decisionTitle ?? "").trim().slice(0, 64)
  const composed = topic
    ? `${contextPrefix} (${topic}): ${feedback}`
    : `${contextPrefix}: ${feedback}`

  const rule = sanitizeCraftRuleText(composed)
  const formatted = formatCraftLessonContent({ agentKey, rule })
  if (!formatted) return null
  return { agentKey, rule, formatted }
}

/**
 * Selects lessons applicable to `agentKey` (exact agent lessons first, then `"team"` lessons),
 * deduplicated case-insensitively and bounded to `MAX_INJECTED_LESSONS` / `MAX_INJECTED_LESSONS_CHARS`.
 */
export function selectRelevantCraftLessons(
  lessons: ReadonlyArray<CraftLessonEntry>,
  agentKey: string,
): CraftLessonEntry[] {
  const target = normalizeCraftAgentKey(agentKey)
  const specific: CraftLessonEntry[] = []
  const shared: CraftLessonEntry[] = []

  for (const item of lessons) {
    const k = normalizeCraftAgentKey(item.agentKey)
    if (k === target) specific.push(item)
    else if (k === "team" && target !== "team") shared.push(item)
  }

  const ordered = [...specific, ...shared]
  const seen = new Set<string>()
  const out: CraftLessonEntry[] = []
  let totalChars = 0

  for (const entry of ordered) {
    const norm = entry.rule.trim().toLowerCase()
    if (!norm || seen.has(norm)) continue
    if (out.length >= MAX_INJECTED_LESSONS) break
    if (totalChars + entry.rule.length > MAX_INJECTED_LESSONS_CHARS && out.length > 0) break
    seen.add(norm)
    out.push(entry)
    totalChars += entry.rule.length
  }

  return out
}

export function buildSpecialistSystemBlock(input: {
  displayName?: string | null
  runtimeAgent?: string | null
  role?: string | null
  persona?: string | null
  tags?: ReadonlyArray<string> | null
  isChief?: boolean
  lessons?: ReadonlyArray<CraftLessonEntry>
}): string {
  const archetype = resolveSpecialistArchetype({
    runtimeAgent: input.runtimeAgent,
    role: input.role,
    tags: input.tags,
    isChief: input.isChief,
  })

  const parts: string[] = []

  if (!input.isChief) {
    const name = (input.displayName ?? "").trim() || (input.runtimeAgent ?? "Specialist").trim()
    const role = (input.role ?? "").trim()
    const header = role ? `SPECIALIST IDENTITY: ${name} — ${role}.` : `SPECIALIST IDENTITY: ${name}.`
    const persona = (input.persona ?? "").trim()
    parts.push(persona ? `${header}\n${persona}` : header)
  }

  parts.push(SPECIALIST_CHARTERS[archetype])
  parts.push(
    "PERMISSION MODEL — CREATOR INHERITANCE: You act with the workspace permissions and connected integrations of the user who spawned you — there are no per-specialist tool restrictions. External mutations that spend funds, open GitHub PRs/issues, publish x402 endpoints, or change payout wallets still pass through Dock's budget and Inbox confirmation gates.",
  )

  const selectedLessons = selectRelevantCraftLessons(
    input.lessons ?? [],
    input.runtimeAgent ?? (input.isChief ? "chief" : "team"),
  )
  if (selectedLessons.length > 0) {
    const lines = selectedLessons.map((l) => `- ${l.rule}`)
    parts.push(
      `WORKSPACE CRAFT FEEDBACK & LEARNED PREFERENCES (apply strictly on this run):\n${lines.join("\n")}`,
    )
  }

  return parts.join("\n\n")
}
