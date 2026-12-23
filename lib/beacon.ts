import type { Assessment } from "./beacon-quality.ts"
import { rollupRunEventsEconomics, type RunEventLike } from "./run-economics.ts"

type Kind = "Tool" | "Skill" | "Knowledge"
type Signal = { kind: Kind; name: string }
type Lesson = Signal & { agent: string; uses: number; unknown: number; wins: number; applied: number }
export type Evidence = {
  id: string
  agent: string
  status: string
  at_time: string
  surface: string
  events: RunEventLike[] | null
  assessment?: Assessment
  positive?: boolean
  negative: boolean
}

// Only suggest a relevant, already enabled read tool. Never promote a side
// effect or interpolate arbitrary historical content into an instruction.
const intents = new Map([
  ["recall_knowledge", /\b(knowledge|repo|codebase|remember|docs|skills?)\b/i],
  ["memory", /\b(knowledge|repo|codebase|remember|docs|skills?)\b/i],
  ["github_activity", /\b(github|commits?|pull requests?|repo)\b/i],
  ["github_list_files", /\b(files?|repo|codebase)\b/i],
  ["github_read_file", /\b(source|implementation|file)\b/i],
  ["inspect_workspace", /\b(workspace|agents?|ventures?|runs?)\b/i],
  ["web_search", /\b(research|search|latest|competitors?)\b/i],
])
// This reserved skill is earned only through approved, output-bound verification.
export const regressionSkill = "Pinpoint regression check"
const regressionKey = "Skill/" + regressionSkill
const regressionIntent = /\b(?:fix(?:es|ing)?|debug(?:ging)?|regressions?|bugfix(?:es)?|troubleshoot(?:ing)?|reproduce (?:a |the |this )?(?:bug|failure))\b/i
const regressionHint =
  "Reproduce the issue with a focused failing test. Isolate the change, then rerun the same scenario with Pinpoint on both versions. Only report a verified fix if the evidence confirms it."
const regressionFormat = [
  "Dock uses this Pinpoint format for self-contained JS/TS repairs. Include one test/pinpoint-<slug>.mjs with the draft PR. In read-only mode, when asked for a test file, return its path and complete runnable contents in your reply.",
  "The first two lines must be comments like the following. Substitute the real function name and all required relative source paths (1–8 existing files including the changed implementation).",
  "// @pinpoint functionName",
  "// @sources src/module.ts",
  'Use import assert from "node:assert/strict" and import the function directly from "../src/module.ts" using the exact declared source extension. No compilation. The first failing assertion must have the exact message "PINPOINT_REGRESSION". Use deterministic synthetic data only. No packages, network, subprocesses, secrets or file I/O.',
  "The unchanged script must reproduce the bug on the base and pass on the fix. Never simulate failure or claim execution without evidence. Explain any unsupported case.",
].join("\n")
const proposalCheck = "Verify proposal delivery"
const jsonCheck = "Verify JSON format"
const bulletCheck = "Verify bullet count"
const checks = new Set([proposalCheck, jsonCheck, bulletCheck])
const needsCheck = (s: Lesson) =>
  s.kind === "Skill" && checks.has(s.name) && s.uses - s.unknown > s.wins && !eligible(s)
export const draftSkill = "Single-pass Tinker build"
export const keyOf = (s: Signal) => s.kind + "/" + s.name
const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x.slice(0, 32) : [])
const eligible = (s: Lesson) => s.wins >= 2 && s.wins / (s.uses - s.unknown) >= 0.75
const simplify = (s: Lesson) =>
  s.kind === "Skill" && s.name === draftSkill && s.uses - s.unknown - s.wins >= 2 && !eligible(s)
function advice(s: Lesson) {
  if (keyOf(s) === regressionKey) {
    if (eligible(s))
      return "Verified in multiple repositories. Builder now gets a reminder to reproduce the issue, isolate the fix and rerun the same test with Pinpoint."
    if (s.wins === 1) return "Verified in one repository. Builder needs a verified fix in another repository and a 75% pass rate before this becomes guidance."
    return "Builder needs verified fixes in two repositories and a 75% pass rate before this becomes guidance."
  }
  if (needsCheck(s)) return "Ask the agent to double-check this requirement on the next matching request."
  if (checks.has(s.name)) return "Track whether requested output requirements were met."
  if (simplify(s))
    return "Ask Chief and Builder for a smaller first draft after repeated repairs or failed builds."
  if (s.kind === "Tool" && !intents.has(s.name))
    return "Tracked for review only. Beacon cannot authorize this action."
  if (!eligible(s)) return "Watching for at least two verified successes and a 75% success rate."
  if (s.kind === "Tool") return "Suggest this tool for matching requests when it is available."
  if (s.name === draftSkill)
    return "Keep the standard build instructions while first drafts consistently pass."
  return "Prefer this match when equally relevant options are available."
}

function cost(events: RunEventLike[]) {
  const calls = events.filter((e) => e.kind === "model_call")
  let estimates = 0,
    estimated = false
  const priced: RunEventLike[] = []
  for (const e of calls) {
    const d = e.data ?? {}
    if (valid(d.costUsd)) {
      priced.push(e)
      if (valid(d.criticCostUsd)) priced.push({ kind: "model_call", data: { costUsd: d.criticCostUsd } })
    } else if (d.estimated === true && valid(d.costCents)) {
      estimated = true
      estimates += d.costCents / 100
    } else return { usd: null, estimated: false }
  }
  const total = rollupRunEventsEconomics(priced).meteredCostUsd
  return { usd: estimated ? estimates + (total ?? 0) : total, estimated }
}

export function beaconReport(rows: Evidence[], recentLimit = 12, regressions = { wins: 0, failures: 0 }) {
  const stats = new Map<string, Lesson>()
  let reportedUsd = 0,
    estimatedUsd = 0,
    priced = 0,
    estimated = 0,
    completed = 0
  const recent = rows.map((row) => {
    const events = row.events ?? []
    const signals = new Map<string, Signal>(),
      applied = new Set<string>()
    let clean = row.status === "succeeded" && !row.negative
    if (row.status === "succeeded") completed++
    const add = (kind: Kind, name: unknown) => {
      if (typeof name !== "string" || !name.trim() || name.length > 160) return
      if (kind === "Skill" && name === regressionSkill) return
      signals.set(keyOf({ kind, name }), { kind, name })
    }
    for (const { kind, data } of events) {
      if (kind === "tool_error" || (kind === "beacon" && data?.error)) clean = false
      if (kind === "tool_call") add("Tool", data?.tool)
      if (kind === "chat_tools") for (const t of list(data?.tools)) add("Tool", t)
      if (kind !== "beacon") continue
      for (const s of list(data?.used) as Signal[]) {
        if (s?.kind === "Skill" || s?.kind === "Knowledge") add(s.kind, s.name)
      }
      for (const key of list(data?.applied)) {
        if (key === regressionKey && (row.agent !== "builder" || row.assessment?.excluded)) continue
        if (typeof key === "string" && key.length <= 175) applied.add(key)
      }
    }
    const drafts = events.filter((e) => e.kind === "model_call" && e.data?.role === "builder").length
    if (row.surface === "Tinker" && drafts) add("Skill", draftSkill)
    const check = row.assessment?.check
    const requirement =
      check === "JSON format"
        ? jsonCheck
        : check === "Bullet count"
          ? bulletCheck
          : row.assessment?.proposal
            ? proposalCheck
            : null
    if (requirement) add("Skill", requirement)
    if (row.assessment?.excluded) signals.clear()
    const quality = row.assessment?.auto ?? "unknown"
    for (const [key, s] of signals) {
      const id = JSON.stringify([row.agent, key])
      const item = stats.get(id) ?? { ...s, agent: row.agent, uses: 0, unknown: 0, wins: 0, applied: 0 }
      item.uses++
      const repaired = s.name === draftSkill && drafts > 1
      const unrelated = (requirement === jsonCheck || requirement === bulletCheck) && s.name !== requirement
      if (unrelated && !row.negative && !row.positive) {
        item.unknown++
      } else if (clean && !repaired && quality !== "fail") {
        if (quality === "pass" || row.positive) item.wins++
        else item.unknown++
      }
      stats.set(id, item)
    }
    const amount = cost(events)
    if (amount.usd !== null) {
      if (amount.estimated) {
        estimated++
        estimatedUsd += amount.usd
      } else {
        priced++
        reportedUsd += amount.usd
      }
    }
    return {
      id: row.id,
      agent: row.agent,
      status: row.status,
      surface: row.surface,
      at: row.at_time,
      ...amount,
      keys: [...applied],
      applied: [...applied].map((k) => k.slice(k.indexOf("/") + 1)),
    }
  })
  // One win per verified repository and one failure per still-broken run.
  // Receiving guidance alone never counts as performing a regression check.
  if (regressions.wins || regressions.failures) {
    stats.set(JSON.stringify(["builder", regressionKey]), {
      kind: "Skill", name: regressionSkill, agent: "builder",
      uses: regressions.wins + regressions.failures, wins: regressions.wins, unknown: 0, applied: 0,
    })
  }
  for (const row of recent)
    for (const key of row.keys) {
      const stat = stats.get(JSON.stringify([row.agent, key]))
      if (stat) stat.applied++
    }
  const lessons = Array.from(stats.values())
    .sort((a, b) => b.applied - a.applied || b.uses - a.uses)
    .map((s) => ({ ...s, advice: advice(s) }))
  return {
    runs: rows.length,
    completed,
    reportedUsd,
    estimatedUsd,
    priced,
    estimated,
    lessons,
    recent: recent.slice(0, recentLimit),
  }
}

export function guide(lessons: Lesson[], agent: string, request: string) {
  const history = lessons.filter((s) => s.agent === agent)
  const used = new Map<string, Signal>(),
    applied = new Set<string>()
  const favorites = history
    .filter(eligible)
    .filter((s) => s.kind !== "Tool" && s.name !== draftSkill && keyOf(s) !== regressionKey && !checks.has(s.name))
  const compact = history.find((s) => simplify(s))
  return {
    prefer: favorites.map((s) => s.name),
    used(kind: "Knowledge" | "Skill", name: string) {
      const key = keyOf({ kind, name })
      if (key === regressionKey) return
      if (used.size < 24 && name.length <= 160) used.set(key, { kind, name })
      if (favorites.some((s) => keyOf(s) === key)) applied.add(key)
    },
    correction(requiresProposal = false, canStagePR = false) {
      const check = history.find(
        (s) =>
          needsCheck(s) &&
          ((requiresProposal && s.name === proposalCheck) ||
            (s.name === jsonCheck && /\bjson\b/i.test(request)) ||
            (s.name === bulletCheck && /\bbullets?\b/i.test(request))),
      )
      const reminders: string[] = []
      if (check) {
        applied.add(keyOf(check))
        if (check.name === proposalCheck)
          reminders.push("Before claiming success, verify that the required proposal was staged. If blocked, say so. Never bypass approvals.")
        else if (check.name === jsonCheck)
          reminders.push("When JSON only is requested, verify the response parses without surrounding prose or fences.")
        else reminders.push("Count the requested bullets before sending.")
      }
      if (agent === "builder" && regressionIntent.test(request) &&
          history.some((s) => keyOf(s) === regressionKey && eligible(s))) {
        applied.add(regressionKey)
        reminders.push(regressionHint, regressionFormat)
      } else if (agent === "builder" && canStagePR) {
        reminders.push(regressionFormat)
      }
      return reminders.join("\n")
    },
    tools(available: object) {
      const match = history.find(
        (s) =>
          s.kind === "Tool" &&
          eligible(s) &&
          Object.hasOwn(available, s.name) &&
          intents.get(s.name)?.test(request),
      )
      if (!match) return ""
      applied.add(keyOf(match))
      return "If needed and permitted, consider " + match.name + " first. Skip redundant calls."
    },
    tinker() {
      if (!compact) return ""
      applied.add(keyOf(compact))
      return " Keep the first version compact. Use simple event handlers and check script quoting before returning it."
    },
    snapshot(error = false) {
      return { used: [...used.values()], applied: [...applied], error }
    },
  }
}
