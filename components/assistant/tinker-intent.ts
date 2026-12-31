// Only a direct user request should start a billable build. Never classify
// assistant prose, URL-prefilled prompts, background jobs or attached files.
type HistoryEntry = { role: string; text: string; experiment?: string }
export type TinkerIntent = { action: "create"; prompt: string } | { action: "open"; experiment?: string }

const ask = /^(?:hey[ ,]+)?(?:chief[ ,]+)?(?:ok(?:ay)?[ ,]+)?(?:please\s+)?(?:(?:can|could|would|will) you\s+|let['’]?s\s+|i (?:want|need) you to\s+)?(?:please\s+)?/i
const build = /^(?:make|build|create|design|generate|prototype|put together|spin up|give|code)\s+(?:(?:me|us)\s+)?/i
const artifact = /\b(?:trackers?|pipelines?|dashboards?|crm|calculators?|estimators?|generators?|planners?|visuali[sz]ers?|simulators?|prototypes?|mockups?|apps?|websites?|landing pages?|games?|quizzes|quiz|timers?|scorecards?|kanban boards?|interactive (?:charts?|maps?|tables?|tools?)|widgets?|forms?|converters?|playgrounds?)\b/i
const operational = /\b(?:github|gitlab|repo(?:s|sitory|sitories)?|commits?|pull requests?|pr|branches|branch|merge|push|deploy(?:ment)?|production|ci|cd|continuous integration|workflow|npm|docker|vercel|build pipeline|pipeline build|deployment pipeline|data pipeline|etl|devops|release pipeline|unit tests?|database migration|source code|codebase|in chat|no tinker)\b/i
const discussion = /\b(?:advice|recommendations?|ideas?|strategy|plan|roadmap|proposal|list|tutorial|instructions?|guide|steps|explanation|outline|specification|spec|prompt|brief|email|copy|summary|report|comparison|research|task|ticket|story|logo|image|description|code snippet|changes?|updates?|edits?|improvements?|fixes?)\b/i
const openCanvas = /^(?:open|show|bring|move|put|build|make|send|launch|try|run|start|switch|take)\s+(?:me\s+)?(?:(?:it|this|that|the (?:app|build|tracker|artifact|last one))\s+)?(?:(?:in|on|into|to)\s+)?(?:the\s+)?tinker(?:\s+canvas)?(?:\s+please)?[.!?]*$/i

function command(text: string) {
  return text.trim().replace(/\s+/g, " ").replace(ask, "")
}

export function isNewArtifact(text: string): boolean {
  if (text.length > 1400 || /--- Attached:/.test(text) || operational.test(text)) return false
  const request = command(text)
  if (!build.test(request)) return false
  const object = request.replace(build, "").split(/\s+(?:for|with|to|that|of|using|based on|which|where|like|from)\s+|[.,!?:;]/i, 1)[0]
  if (discussion.test(object) || /^(?:it|this|that|my|our|the)\b/i.test(object)) return false
  return artifact.test(object) || /\bin tinker\b/i.test(request)
}

export function tinkerIntent(text: string, history: HistoryEntry[] = []): TinkerIntent | null {
  const request = command(text)
  if (!openCanvas.test(request)) return isNewArtifact(text) ? { action: "create", prompt: text.trim() } : null
  if (!/\b(?:it|this|that|the (?:app|build|tracker|artifact|last one))\b/i.test(request)) return { action: "open" }
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]
    if (entry.role === "assistant" && entry.experiment && /^[a-f0-9-]{36}$/.test(entry.experiment)) {
      // Older Dock builds sometimes treated the navigation command itself as a brief.
      const previous = history[i - 1]
      if (previous?.role === "user" && openCanvas.test(command(previous.text))) continue
      return { action: "open", experiment: entry.experiment }
    }
    if (entry.role === "user" && !openCanvas.test(command(entry.text)) && isNewArtifact(entry.text)) return { action: "create", prompt: entry.text.trim() }
  }
  return { action: "open" }
}

// For unfamiliar ideas, offer an explicit opt-in rather than expanding the
// auto-build vocabulary (or silently turning an ordinary chat into a build).
export function offerTinkerBuild(text: string) {
  const request = command(text)
  return text.length <= 1400 && !/--- Attached:/.test(text) && !operational.test(text)
    && /^(?:build|make|create|prototype|code|spin up)\s+(?:(?:me|us)\s+)?(?:a|an|some|something)\s+\S/i.test(request)
    && !discussion.test(request) && !isNewArtifact(text)
}

const runId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
type SavedTurn = {role: string; metadata?: unknown}

// Only saved assistant receipts in this conversation can suggest a parent.
// This is a draft handoff, never a submission. A later board check binds it to
// one unique card; old receipts alone cannot restore a deleted card's data.
export function revisionTargets(text: string, history: readonly SavedTurn[], offerOnly = false) {
  if (text.length > 1400 || /--- Attached:/.test(text) || operational.test(text)) return []
  const request = command(text)
  if (!/^(?:add|remove|replace|update|revise|change|improve|tweak|redesign|turn|give|make)\s/i.test(request)) return []
  if (discussion.test(request.slice(request.indexOf(" ")+1))) return []
  // Match a direct target, not e.g. "make a game for the website".
  const name = request.replace(/^(?:add|remove|replace) .+ (?:to|from|on|in) /i, "")
    .replace(/^(?:update|revise|change|improve|tweak|redesign|turn|give|make) /i, "")
  const reference = name.match(/^(?:that|this|the) (.+?)(?= (?:to|with|so|into|and|for|in|a|an) |[,.!?]|$)/i)
  const explicit = reference && (artifact.test(reference[1]) || /^(?:artifact|tinker build|tool)$/i.test(reference[1]))
  const runs = history.map(turn => {
    const meta = turn.metadata as {kind?: unknown; experiment?: unknown} | undefined
    return turn.role === "assistant" && meta?.kind === "tinker" && typeof meta.experiment === "string" && runId.test(meta.experiment)
      ? meta.experiment : undefined
  })
  // Terse "add a leaderboard" requests can also opt in, but Send stays Chat.
  if (offerOnly && !(runs.at(-1) && /^(?:add|remove|replace) (?:a|an|the) \S/i.test(request))) return []
  if (!offerOnly && !explicit && !(runs.at(-1) && /^(?:(?:give|make|turn|change|improve|tweak|redesign|update|revise) it\b|(?:add|remove|replace) .+ (?:to|from|in) it[.!?]*$)/i.test(request))) return []
  return [...new Set(runs.filter((id): id is string => !!id))].reverse()
}

export function revisionCards<T extends {runId?: string}>(targets: string[], items: T[]) {
  return targets.flatMap(id => {
    const matches = items.filter(item => item.runId === id)
    return matches.length === 1 ? matches : []
  })
}
