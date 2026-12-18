/**
 * Project briefs and the work ledger (central thread spec, v1). Pure functions only: no I/O, so the
 * node tests can load this file directly (see test/briefs.test.mjs). Only pure modules are imported.
 *
 * Rules enforced here:
 *  - Only an approved brief can create a run. Chat text, @mentions and model output never spawn work.
 *  - The chief of staff proposes work by emitting a fenced ```brief JSON block. The server validates it.
 *  - Every brief has a hard budget cap; the run inherits it.
 */

import { type LandingBinding, validateLandingBinding } from "./landing-sync.ts"
import { topoWaves } from "./swarm-dag.ts"

export const BRIEF_STATES = ["proposed", "approved", "running", "succeeded", "failed", "cancelled"] as const
export type BriefState = (typeof BRIEF_STATES)[number]

export const RISK_FLAGS = ["spends_money", "contacts_people", "publishes_externally", "deletes_data"] as const
export type RiskFlag = (typeof RISK_FLAGS)[number]

export const LEDGER_KINDS = [
  "brief_proposed",
  "brief_cancelled",
  "run_started",
  "run_succeeded",
  "run_failed",
] as const
export type LedgerKind = (typeof LEDGER_KINDS)[number]

export const BRIEF_GOAL_MAX = 280
export const BRIEF_CONTEXT_MAX = 2000
export const BRIEF_DELIVERABLES_MAX = 8
export const BRIEF_DELIVERABLE_MAX = 200
export const DEFAULT_BRIEF_BUDGET_CENTS = 100
const AGENT_KEY = /^[a-z0-9_-]{1,64}$/
const STEP_ID = /^[A-Za-z0-9_-]{1,64}$/

/** One subagent's share of a task: who does it and the self-contained prompt it receives. */
export interface Assignment {
  /** Roster key. Null in a raw proposal means "the chief decides"; the server resolves it. */
  agentKey: string | null
  prompt: string
  /** Skill names the chief expects this subagent to use. Free text, capped; resolved against the skill library later. */
  skills: string[]
  /** Stable step id within the brief. Generated as s1..sn when omitted. */
  id?: string
  /** The run only counts as done if it stages a draft PR (repo fixes). */
  requiresProposal?: boolean
  /** Step ids that must succeed before this assignment may run. */
  dependsOn?: string[]
  /** Optional landing-page binding metadata forwarded into task_runs.payload and Inbox artifact messages. */
  landingBinding?: LandingBinding | Record<string, unknown>
}

export const MAX_SKILLS_PER_ASSIGNMENT = 8

export const MAX_ASSIGNMENTS = 4
export const ASSIGNMENT_PROMPT_MAX = 4000

export interface BriefProposal {
  goal: string
  context: string
  deliverables: string[]
  budgetCents: number
  /** The first assignment's agent, kept for display and the agent_key column. */
  agentKey: string | null
  assignments: Assignment[]
  riskFlags: RiskFlag[]
}

export interface ParsedBriefs {
  /** Assistant text with every brief block removed. This is what the thread shows. */
  text: string
  /** Valid proposals in the order they appeared. Invalid blocks are dropped, not guessed at. */
  proposals: BriefProposal[]
  /** Reasons for blocks that were dropped. Surfaced to the model/log, never to spend. */
  rejected: string[]
}

const BLOCK = /```brief[ \t]*\r?\n([\s\S]*?)```/g

/** Removes complete brief blocks and any unfinished one still streaming. Safe for live display. */
export function stripBriefBlocks(text: string): string {
  const closed = text.replace(BLOCK, "")
  const open = closed.indexOf("```brief")
  return (open === -1 ? closed : closed.slice(0, open)).replace(/\n{3,}/g, "\n\n").trim()
}

/** Derives risk flags from the brief's own words. The model may under-report; this is a floor. */
export function detectRiskFlags(text: string): RiskFlag[] {
  const t = text.toLowerCase()
  const flags: RiskFlag[] = []
  if (/\b(pay|payment|buy|purchase|spend|invoice|refund|ads?|budget|charge|checkout)\b/.test(t)) flags.push("spends_money")
  if (/\b(email|e-mail|outreach|dm|message|contact|cold|reply to)\b/.test(t)) flags.push("contacts_people")
  if (/\b(publish|post|deploy|launch|tweet|announce|release)\b/.test(t)) flags.push("publishes_externally")
  if (/\b(delete|remove|drop|wipe|purge)\b/.test(t)) flags.push("deletes_data")
  return flags
}

function asStringArray(value: unknown, maxItems: number, maxLen: number): string[] | null {
  if (!Array.isArray(value)) return null
  const items = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().slice(0, maxLen))
    .filter((v) => v.length > 0)
  if (items.length === 0 || items.length > maxItems) return null
  return items
}

function detectRiskFlagsFor(goal: string, deliverables: string[], context: string, b: Record<string, unknown>): RiskFlag[] {
  const declared = Array.isArray(b.risk_flags)
    ? b.risk_flags.filter((f): f is RiskFlag => typeof f === "string" && (RISK_FLAGS as readonly string[]).includes(f))
    : []
  return Array.from(new Set<RiskFlag>([...declared, ...detectRiskFlags(`${goal} ${deliverables.join(" ")} ${context}`)]))
}

/** Validates one parsed brief object. Returns a proposal or a human-readable rejection reason. */
function parseAssignments(raw: unknown): Assignment[] | string {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return "assignments must be a list"
  if (raw.length === 0 || raw.length > MAX_ASSIGNMENTS) return `assignments needs 1 to ${MAX_ASSIGNMENTS} entries`
  const out: Assignment[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") return "each assignment must be an object"
    const a = item as Record<string, unknown>
    const prompt = typeof a.prompt === "string" ? a.prompt.trim() : ""
    if (!prompt) return "each assignment needs a prompt"
    if (prompt.length > ASSIGNMENT_PROMPT_MAX) return "an assignment prompt is too long"
    let agentKey: string | null = null
    if (a.agent !== undefined && a.agent !== null) {
      if (typeof a.agent !== "string" || !AGENT_KEY.test(a.agent)) return "assignment agent is not a valid key"
      agentKey = a.agent
    }
    let id: string | undefined
    if (a.id !== undefined && a.id !== null) {
      if (typeof a.id !== "string" || !STEP_ID.test(a.id.trim())) return "assignment id is not a valid step id"
      id = a.id.trim()
    }
    let dependsOn: string[] | undefined
    if (a.dependsOn !== undefined && a.dependsOn !== null) {
      if (!Array.isArray(a.dependsOn)) return "assignment dependsOn must be a list of step ids"
      const deps: string[] = []
      for (const dep of a.dependsOn) {
        if (typeof dep !== "string" || !STEP_ID.test(dep.trim())) return "assignment dependsOn must be a list of step ids"
        const key = dep.trim()
        if (!deps.includes(key)) deps.push(key)
      }
      if (deps.length > MAX_ASSIGNMENTS) return "an assignment has too many dependencies"
      dependsOn = deps
    }
    const skills = Array.isArray(a.skills)
      ? a.skills.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 80)).filter(Boolean).slice(0, MAX_SKILLS_PER_ASSIGNMENT)
      : []
    const assignment: Assignment = { agentKey, prompt, skills }
    if (id) assignment.id = id
    if (dependsOn && dependsOn.length > 0) assignment.dependsOn = dependsOn
    if (a.landingBinding && typeof a.landingBinding === "object" && !Array.isArray(a.landingBinding)) {
      const checked = validateLandingBinding(a.landingBinding)
      assignment.landingBinding = checked.ok ? checked.value : (a.landingBinding as Record<string, unknown>)
    }
    out.push(assignment)
  }

  // Fail closed: unknown dependency ids and cycles reject the whole brief.
  const dag = topoWaves(
    out.map((a) => ({ id: a.id, agentKey: a.agentKey ?? "", dependsOn: a.dependsOn })),
  )
  if (dag.errors.length > 0) return dag.errors[0]
  return out
}

export function validateBrief(raw: unknown, maxBudgetCents: number): BriefProposal | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "brief is not an object"
  const b = raw as Record<string, unknown>

  const goal = typeof b.goal === "string" ? b.goal.trim() : ""
  if (!goal) return "brief has no goal"
  if (goal.length > BRIEF_GOAL_MAX) return "goal is too long"

  const deliverables = asStringArray(b.deliverables, BRIEF_DELIVERABLES_MAX, BRIEF_DELIVERABLE_MAX)
  if (!deliverables) return "brief needs 1 to 8 deliverables"

  const context = typeof b.context === "string" ? b.context.trim().slice(0, BRIEF_CONTEXT_MAX) : ""

  let budgetCents = DEFAULT_BRIEF_BUDGET_CENTS
  if (b.budget_cents !== undefined) {
    if (typeof b.budget_cents !== "number" || !Number.isInteger(b.budget_cents) || b.budget_cents < 1) {
      return "budget_cents must be a positive integer"
    }
    // Clamp rather than reject: the model proposes, the server caps.
    budgetCents = Math.min(b.budget_cents, maxBudgetCents)
  }

  let agentKey: string | null = null
  if (b.agent !== undefined && b.agent !== null) {
    if (typeof b.agent !== "string" || !AGENT_KEY.test(b.agent)) return "agent is not a valid key"
    agentKey = b.agent
  }

  const parsed = parseAssignments(b.assignments)
  if (typeof parsed === "string") return parsed
  // Without explicit assignments, the whole task goes to the single agent named (or the chief) with the standard prompt.
  const assignments: Assignment[] =
    parsed.length > 0
      ? parsed
      : [{ agentKey, prompt: composeRunPrompt({ goal, context, deliverables, budgetCents, riskFlags: [] }), skills: [] }]
  const firstAgent = assignments[0].agentKey ?? agentKey
  return { goal, context, deliverables, budgetCents, agentKey: firstAgent, assignments, riskFlags: detectRiskFlagsFor(goal, deliverables, context, b) }
}

/** Finds every ```brief block, validates it, and returns the cleaned text. */
export function parseBriefBlocks(text: string, maxBudgetCents: number): ParsedBriefs {
  const proposals: BriefProposal[] = []
  const rejected: string[] = []
  for (const match of text.matchAll(BLOCK)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1])
    } catch {
      rejected.push("brief block is not valid JSON")
      continue
    }
    const result = validateBrief(parsed, maxBudgetCents)
    if (typeof result === "string") rejected.push(result)
    else proposals.push(result)
  }
  return { text: stripBriefBlocks(text), proposals, rejected }
}

/**
 * Detects a leading @mention of a roster agent. Matching is case-insensitive against each agent's
 * display name (spaces removed) and runtime key. Unknown mentions are left in the text untouched.
 */
export function parseMention(
  text: string,
  roster: Array<{ key: string; displayName: string }>,
): { agentKey: string | null; text: string } {
  const m = /^\s*@([A-Za-z0-9_-]{1,64})\b[:,]?\s*/.exec(text)
  if (!m) return { agentKey: null, text }
  const token = m[1].toLowerCase()
  const hit = roster.find(
    (a) => a.key.toLowerCase() === token || a.displayName.replace(/\s+/g, "").toLowerCase() === token,
  )
  if (!hit) return { agentKey: null, text }
  return { agentKey: hit.key, text: text.slice(m[0].length).trim() }
}

export interface RosterEntry {
  key: string
  displayName: string
  isChief: boolean
}

/** The workspace's chief of staff: the agent flagged as chief, else the first roster entry, else null. No name is assumed. */
export function pickChief(roster: RosterEntry[]): RosterEntry | null {
  return roster.find((a) => a.isChief) ?? roster[0] ?? null
}

/** Only `proposed` briefs can be approved or cancelled. Everything else is terminal or already running. */
export function canApprove(state: BriefState): boolean {
  return state === "proposed"
}
export function canCancel(state: BriefState): boolean {
  return state === "proposed"
}

/** Maps a finished run's status to the brief state and the ledger kind written for it. */
export function outcomeForRun(status: "succeeded" | "failed" | "cancelled"): {
  briefState: BriefState
  ledgerKind: LedgerKind
} {
  if (status === "succeeded") return { briefState: "succeeded", ledgerKind: "run_succeeded" }
  return { briefState: "failed", ledgerKind: "run_failed" }
}

/** The prompt a subagent receives for an approved brief. Deliverables and limits are explicit. */
export function composeRunPrompt(brief: {
  goal: string
  context: string
  deliverables: string[]
  budgetCents: number
  riskFlags: RiskFlag[]
}): string {
  const lines = [`Goal: ${brief.goal}`]
  if (brief.context) lines.push("", "Context:", brief.context)
  lines.push("", "Deliverables:", ...brief.deliverables.map((d, i) => `${i + 1}. ${d}`))
  lines.push(
    "",
    `Budget: ${(brief.budgetCents / 100).toFixed(2)} USD. Stop and report if you cannot finish within it.`,
  )
  if (brief.riskFlags.length > 0) {
    lines.push(`The owner approved this knowing it may: ${brief.riskFlags.join(", ").replace(/_/g, " ")}.`)
  }
  lines.push("", "Report what you produced, what you checked, and anything left undone.")
  return lines.join("\n")
}

/** Wraps one assignment's prompt with its budget and the report contract. */
export function assignmentRunPrompt(a: { prompt: string; skills: string[] }, budgetCents: number, riskFlags: RiskFlag[]): string {
  const lines = [a.prompt]
  if (a.skills.length > 0) lines.push("", `Skills to use if available: ${a.skills.join(", ")}.`)
  lines.push("", `Budget: ${(budgetCents / 100).toFixed(2)} USD. Stop and report if you cannot finish within it.`)
  if (riskFlags.length > 0) {
    lines.push(`The owner approved this knowing it may: ${riskFlags.join(", ").replace(/_/g, " ")}.`)
  }
  lines.push("", "Report what you produced, what you checked, and anything left undone.")
  return lines.join("\n")
}

/** How a task block is written. Shared by the protocol prompt and the make-a-task instruction. */
const BLOCK_SHAPE = `\`\`\`brief
{"goal": "one sentence", "context": "shared facts every assignee needs", "deliverables": ["concrete output 1"], "budget_cents": 300, "assignments": [{"agent": "<roster key>", "prompt": "self-contained prompt for this agent", "skills": ["optional skill names"]}]}
\`\`\``

/** System-prompt block that teaches the chief of staff the task protocol. Appended for project chats. */
export function buildProtocolPrompt(roster: Array<{ key: string; displayName: string }>): string {
  const who = roster.length > 0
    ? roster.map((a) => `- "${a.key}": ${a.displayName}`).join("\n")
    : "- (no roster agents yet; leave agent out and the chief will do it)"
  return `
You work inside a project's central thread. For brainstorming and casual questions, respond naturally and emit no task block.
Real tasks (building, writing, researching, sending, publishing, changing anything, spending money) are
delegated to subagents, and they never start from chat. When the owner asks for a task, reply in one or two
sentences and then append exactly one fenced block tagged brief, containing JSON and nothing else. The block
is the task proposal. The owner approves it before any subagent runs.

Roster agents you may assign (use the key in "agent"):
${who}

${BLOCK_SHAPE}

Rules:
- "assignments" has one entry per subagent that does part of the task (1 to 4). Each prompt must stand on its
  own: the goal, the facts and decisions from this thread that matter to that agent, what to produce, what done
  looks like, and what to leave alone. A subagent cannot see this thread.
- If a tool already staged this request, do not append a duplicate brief.
- Your job is to distill the owner's request into a task that the roster can carry out. Choose the agents,
  split the work, and name skills where a subagent should use one.
- Deliverables are concrete and checkable. Keep budget_cents as small as the job allows.
- Do not claim the task is done or started. If the request is a question, answer it and emit no task block.`
}

/** Extra instruction for the "Make this a task" action. The owner selected a message and wants it turned into work. */
export const MAKE_TASK_INSTRUCTION = `
The owner asked you to make this conversation a task. Read the whole thread above before deciding:
the earlier messages, decisions and corrections are the context. Then decide:
1. The single outcome the team should deliver.
2. Which roster agents should do it (one or more), and what each one does.
3. For each agent, a self-contained prompt that carries the context it needs from the thread.
Emit one brief block with that task. If the thread does not describe real work, say why in one or two
sentences and emit no block.`

// ── Project monthly spend cap ───────────────────────────────────────────────

export const MAX_MONTHLY_CAP_CENTS = 1_000_000

/** Start of the UTC calendar month containing `now`. The cap window resets here. */
export function monthStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

/**
 * Validates a cap set by the owner. null clears the cap (no limit). Otherwise a whole number of cents, 0 to $10,000.
 * Returns the cents or an error string.
 */
export function validateCapCents(raw: unknown): number | null | string {
  if (raw === null) return null
  if (typeof raw !== "number" || !Number.isInteger(raw)) return "capCents must be a whole number of cents or null"
  if (raw < 0 || raw > MAX_MONTHLY_CAP_CENTS) return `capCents must be between 0 and ${MAX_MONTHLY_CAP_CENTS}`
  return raw
}

export interface CapCheck {
  ok: boolean
  capCents: number | null
  /** Spend already recorded this month (finished runs). */
  spentCents: number
  /** Budgets of approved and running briefs, including the one being checked. */
  reservedCents: number
  /** Cap minus spent and reserved. Null when there is no cap. Negative means over. */
  remainingCents: number | null
}

/**
 * Monthly cap check. Run after the brief is flipped to approved, so its own budget is inside `reservedCents`.
 * No cap always passes. Otherwise spent + reserved must fit under the cap.
 */
export function checkMonthlyCap(input: { capCents: number | null; spentCents: number; reservedCents: number }): CapCheck {
  const { capCents, spentCents, reservedCents } = input
  if (capCents === null) return { ok: true, capCents, spentCents, reservedCents, remainingCents: null }
  const remainingCents = capCents - spentCents - reservedCents
  return { ok: remainingCents >= 0, capCents, spentCents, reservedCents, remainingCents }
}

// ── Swarm fan-in synthesis ──────────────────────────────────────────────────

export const SPECIALIST_LABELS: Record<string, string> = {
  scout: "Researcher",
  builder: "Builder",
  "deal-flow": "Growth",
  baron: "Operations",
}

export const SWARM_SUMMARY_MAX = 2000
export const SWARM_MARKDOWN_MAX = 8000

export interface SwarmSynthesisRun {
  agentKey: string
  agentName?: string | null
  status: string
  output: string | null
  error?: string | null
}

function trimTopHeading(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  const stripped = trimmed.replace(/^#{1,2}\s+[^\r\n]+(?:\r?\n)+/, "").trim()
  return stripped || trimmed.replace(/^#{1,2}\s+/, "").trim()
}

function firstTakeaway(raw: string): string {
  const cleaned = trimTopHeading(raw)
  if (!cleaned) return ""
  const candidates = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !/^[-*_]{3,}$/.test(l) &&
        !/^```/.test(l) &&
        !/^\|?[\s:-]+\|[\s|:-]*$/.test(l) &&
        !/^#{1,6}\s+/.test(l) &&
        !/:\s*$/.test(l) &&
        !/\b(unavailable|what i attempted)\b/i.test(l) &&
        !/^([a-z]+\s+date|date|product|venture|scope|status|author|prepared by|target|topic|objective)\s*:/i.test(
          l.replace(/\*\*/g, "").replace(/^[-*+>]\s+/, ""),
        ) &&
        !/^(understood|certainly|sure|here is|below is|let me )/i.test(
          l.replace(/\*\*/g, "").replace(/^[-*+>]\s+/, ""),
        ) &&
        !/^(search unavailable|what i |i'll proceed|i will proceed|note:|disclaimer:|assumptions?:)/i.test(l) &&
        /[a-zA-Z0-9]{3,}/.test(l),
    )
  const substantive = candidates.find((l) => l.length >= 24) ?? candidates[0]
  const pick = substantive ?? cleaned.split(/\r?\n/).find((l) => /[a-zA-Z0-9]{3,}/.test(l) && !/:\s*$/.test(l.trim())) ?? ""
  return pick
    .replace(/^[-*+>]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^\|+|\|+$/g, "")
    .replace(/\s*\|\s*/g, " — ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

function clipText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`
}

/**
 * Combines 1+ finished specialist runs into a structured Chief synthesis (`fullMarkdown`, <=8000 chars)
 * and a crisp executive digest (`summary`, <=2000 chars for `project_briefs.output_summary`).
 */
export function composeSwarmSynthesis(
  goal: string,
  runs: ReadonlyArray<SwarmSynthesisRun>,
): { summary: string; fullMarkdown: string } {
  const cleanGoal = goal.trim().replace(/\s+/g, " ").slice(0, BRIEF_GOAL_MAX) || "Untitled brief"
  const total = runs.length
  const succeeded = runs.filter((r) => r.status === "succeeded")

  // Executive digest (`[Researcher] ... · [Builder] ...`), budgeted per succeeded specialist so none are dropped.
  const digestEntries = succeeded
    .map((r) => {
      const label = SPECIALIST_LABELS[r.agentKey] ?? (r.agentName?.trim() || r.agentKey || "Specialist")
      const takeaway = r.output ? firstTakeaway(r.output) : ""
      return takeaway ? { label, takeaway } : null
    })
    .filter((x): x is { label: string; takeaway: string } => x !== null)

  let summary = ""
  if (digestEntries.length > 0) {
    const separatorOverhead = (digestEntries.length - 1) * 3
    const perEntryBudget = Math.max(
      40,
      Math.floor((SWARM_SUMMARY_MAX - separatorOverhead) / digestEntries.length),
    )
    summary = digestEntries
      .map(({ label, takeaway }) => {
        const prefix = `[${label}] `
        return `${prefix}${clipText(takeaway, Math.max(20, perEntryBudget - prefix.length))}`
      })
      .join(" · ")
      .slice(0, SWARM_SUMMARY_MAX)
  }

  // Full Markdown deliverable (`# Swarm deliverable — ${goal}` + status header + `## <AgentName>` per run).
  const header = `# Swarm deliverable — ${cleanGoal}\n\n_${succeeded.length}/${total} specialists succeeded_`
  if (total === 0) {
    return { summary, fullMarkdown: header.slice(0, SWARM_MARKDOWN_MAX) }
  }

  const availableForSections = Math.max(400, SWARM_MARKDOWN_MAX - header.length - total * 4)
  const perSectionBudget = Math.max(120, Math.floor(availableForSections / total))

  const sections = runs.map((r) => {
    const agentHeading = r.agentName?.trim() || SPECIALIST_LABELS[r.agentKey] || r.agentKey || "Specialist"
    const prefix = `## ${agentHeading}\n\n`
    let body: string
    if (r.status === "succeeded") {
      body = r.output ? trimTopHeading(r.output) : "_Completed with no output._"
      if (!body) body = "_Completed with no output._"
    } else {
      const reason = r.error?.trim() || r.status || "did not finish"
      body = `_Specialist ${r.status}: ${reason}._`
    }
    const maxBody = Math.max(40, perSectionBudget - prefix.length)
    return `${prefix}${clipText(body, maxBody)}`
  })

  const fullMarkdown = clipText(`${header}\n\n${sections.join("\n\n")}`, SWARM_MARKDOWN_MAX)
  return { summary, fullMarkdown }
}
