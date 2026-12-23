import { rollupRunEventsEconomics, type RunEventLike } from "./run-economics.ts"

type Kind = "Tool" | "Skill" | "Knowledge"
type Signal = { kind: Kind; name: string }
type Lesson = Signal & { agent: string; uses: number; wins: number; applied: number }
export type Evidence = {
  id: string
  agent: string
  status: string
  at_time: string
  surface: string
  events: RunEventLike[] | null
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
export const draftSkill = "Single-pass Tinker build"
export const keyOf = (s: Signal) => s.kind + "/" + s.name
const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x.slice(0, 32) : [])
const eligible = (s: Lesson) => s.wins >= 2 && s.wins / s.uses >= 0.75
const simplify = (s: Lesson) =>
  s.kind === "Skill" && s.name === draftSkill && s.uses - s.wins >= 2 && !eligible(s)
function advice(s: Lesson) {
  if (simplify(s))
    return "Ask Chief and Builder for a smaller first draft after repeated repairs or failed builds."
  if (s.kind === "Tool" && !intents.has(s.name))
    return "Tracked for review only. Beacon cannot authorize this action."
  if (!eligible(s)) return "Watching for at least two clean completions and a 75% success rate."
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

export function beaconReport(rows: Evidence[], recentLimit=12) {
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
      for (const key of list(data?.applied))
        if (typeof key === "string" && key.length <= 175) applied.add(key)
    }
    const drafts = events.filter((e) => e.kind === "model_call" && e.data?.role === "builder").length
    if (row.surface === "Tinker" && drafts) add("Skill", draftSkill)
    for (const [key, s] of signals) {
      const id = JSON.stringify([row.agent, key])
      const item = stats.get(id) ?? { ...s, agent: row.agent, uses: 0, wins: 0, applied: 0 }
      item.uses++
      if (clean && !(s.name === draftSkill && drafts > 1)) item.wins++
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
  const favorites = history.filter(eligible).filter((s) => s.kind !== "Tool" && s.name !== draftSkill)
  const compact = history.find((s) => simplify(s))
  return {
    prefer: favorites.map((s) => s.name),
    used(kind: "Knowledge" | "Skill", name: string) {
      const key = keyOf({ kind, name })
      if (used.size < 24 && name.length <= 160) used.set(key, { kind, name })
      if (favorites.some((s) => keyOf(s) === key)) applied.add(key)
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
