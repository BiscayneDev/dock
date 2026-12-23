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
  if (discussion.test(object) || /^(?:it|this|that|my|our|the existing)\b/i.test(object)) return false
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
