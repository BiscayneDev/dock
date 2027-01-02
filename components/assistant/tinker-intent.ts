// Only a direct user request should start a billable build. Never classify
// assistant prose, URL-prefilled prompts, background jobs or attached files.
type HistoryEntry = { role: string; text: string; experiment?: string }
export type TinkerIntent = { action: "create"; prompt: string } | { action: "open"; experiment?: string }

const ask = /^(?:hey[ ,]+)?(?:chief[ ,]+)?(?:ok(?:ay)?[ ,]+)?(?:please\s+)?(?:(?:can|could|would|will) you\s+|let['’]?s\s+|i (?:want|need) you to\s+)?(?:please\s+)?/i
const build = /^(?:make|build|create|design|generate|prototype|put together|spin up|mock up|sketch(?: out)?|give|code)\s+(?:(?:me|us)\s+)?/i
const artifact = /\b(?:trackers?|pipelines?|dashboards?|crm|calculators?|estimators?|generators?|planners?|visuali[sz]ers?|simulators?|prototypes?|mockups?|apps?|websites?|landing pages?|games?|quizzes|quiz|timers?|scorecards?|kanban boards?|interactive (?:charts?|maps?|tables?|tools?)|widgets?|forms?|converters?|playgrounds?)\b/i
const operational = /\b(?:github|gitlab|repo(?:s|sitory|sitories)?|commits?|pull requests?|pr|branches|branch|merge|push|deploy(?:ment)?|production|ci|cd|continuous integration|workflow|npm|docker|vercel|build pipeline|pipeline build|deployment pipeline|data pipeline|etl|devops|release pipeline|unit tests?|database migration|source code|codebase|in chat|no tinker)\b/i
const discussion = /\b(?:advice|recommendations?|ideas?|strategy|plan|roadmap|proposal|list|tutorial|instructions?|guide|steps|explanation|outline|specification|spec|prompt|brief|email|copy|summary|report|comparison|research|task|ticket|story|logo|image|description|code snippet|changes?|updates?|edits?|improvements?|fixes?)\b/i
const openCanvas = /^(?:open|show|bring|move|put|build|make|send|launch|try|run|start|switch|take)\s+(?:me\s+)?(?:(?:it|this|that|the (?:app|build|tracker|artifact|last one))\s+)?(?:(?:in|on|into|to)\s+)?(?:the\s+)?tinker(?:\s+canvas)?(?:\s+please)?[.!?]*$/i

function command(text: string) {
  return text.trim().replace(/\s+/g, " ").replace(ask, "")
}

// A concept is a first visual draft only with an explicit making verb and
// a subject. "Give me ideas for ..." is still a conversation with Chief.
const concept = /^(?:spin up|mock up|sketch(?: out)?|prototype|design|build) (?:me |us )?(?:an? |one )(?:product |visual |business )?(?:idea|concept) for (.+)$/i
const optOut = /\b(?:don['’]t|do not|never|without|not) (?:actually |yet |in |use |using )?(?:build(?:ing)?|mak(?:e|ing)|creat(?:e|ing)|generat(?:e|ing)|design(?:ing)?|spin(?:ning)?|spend(?:ing)?|tinker)\b/i
const chatOnly = /\b(?:no (?:build|spend)|(?:chat|text|advice|ideas?|brainstorming) only|(?:just|only) (?:discuss|talk|brainstorm|explain))\b/i
const outbound = /\b(?:publish|send|email|launch) (?:it|this|that|to)\b/i

function excluded(text: string) {
  if (text.length > 1400 || /--- Attached:/.test(text)) return true
  const message = text.replace(/\s+/g, " ")
  return operational.test(message) || optOut.test(message) || chatOnly.test(message) || outbound.test(message)
}

export function isNewArtifact(text: string): boolean {
  if (excluded(text)) return false
  const request = command(text)
  if (!build.test(request)) return false
  const subject = request.match(concept)?.[1]
  if (subject) return /[\p{L}\p{N}]/u.test(subject) && !discussion.test(subject)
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
  if (excluded(text) || discussion.test(request) || isNewArtifact(text)) return false
  // A noun phrase can offer the same shortcut but never dispatch on Send.
  return /^(?:build|make|create|prototype|code|spin up|mock up|sketch(?: out)?)\s+(?:(?:me|us)\s+)?(?:a|an|some|something)\s+\S/i.test(request)
    || (/^an? /i.test(request) && artifact.test(request) && !request.includes("?"))
}

const runId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
type SavedTurn = {id?: string; role: string; metadata?: unknown}
export type ReceiptJump = {id: string; messageId: string; tailId: string}

function receiptRun(turn: SavedTurn) {
  const meta = turn.metadata as {kind?: unknown; experiment?: unknown} | undefined
  return turn.role === "assistant" && meta?.kind === "tinker" && typeof meta.experiment === "string" && runId.test(meta.experiment)
    ? meta.experiment : undefined
}

// A field alone doesn't identify an artifact. Only a deliberate, verified
// receipt selection may turn Send into a revision draft. Without it the
// shortcut is opt-in, and multiple receipts require the existing chooser.
export function fieldRevisionTargets(text: string, history: readonly SavedTurn[], visibleTailId: string | undefined,
  opened?: ReceiptJump, offerOnly = false): string[] {
  if (!visibleTailId || visibleTailId !== history.at(-1)?.id || excluded(text)) return []
  const request = command(text)
  if (discussion.test(request.slice(request.indexOf(" ")+1)) || !/^(?:make|change|update|rewrite|shorten|improve|revise|tweak) (?:the|this|that) (?:headline|subheadline|cta|call[ -]to[ -]action|button label|button text)(?: (?:to|with|more|less) .+| (?:shorter|longer|clearer|bolder|stronger|punchier))?[.!?]*$/i.test(request)) return []
  if (opened) {
    const matches = history.filter(turn => turn.id === opened.messageId)
    return opened.messageId && opened.tailId === visibleTailId && matches.length === 1 && receiptRun(matches[0]) === opened.id
      ? [opened.id] : []
  }
  if (!offerOnly || !receiptRun(history[history.length - 1])) return []
  return [...new Set(history.map(receiptRun).filter((id): id is string => !!id))].reverse()
}

// Only saved assistant receipts in this conversation can suggest a parent.
// This is a draft handoff, never a submission. A later board check binds it to
// one unique card; old receipts alone cannot restore a deleted card's data.
export function revisionTargets(text: string, history: readonly SavedTurn[], offerOnly = false) {
  if (excluded(text)) return []
  const request = command(text)
  if (!/^(?:add|remove|replace|update|revise|change|improve|tweak|redesign|turn|give|make)\s/i.test(request)) return []
  const into = request.match(/^turn (?:this|that)(?: idea| concept)? into (.+)$/i)?.[1]
  if (discussion.test(into ?? request.slice(request.indexOf(" ")+1))) return []
  // Match a direct target, not e.g. "make a game for the website".
  const name = request.replace(/^(?:add|remove|replace) .+ (?:to|from|on|in) /i, "")
    .replace(/^(?:update|revise|change|improve|tweak|redesign|turn|give|make) /i, "")
  const reference = name.match(/^(?:that|this|the) (.+?)(?= (?:to|with|so|into|and|for|in|a|an) |[,.!?]|$)/i)
  const explicit = !into && reference && (artifact.test(reference[1]) || /^(?:artifact|tinker build|tool)$/i.test(reference[1]))
  const runs = history.map(receiptRun)
  // Terse "add a leaderboard" requests can also opt in, but Send stays Chat.
  if (offerOnly && !(runs.at(-1) && /^(?:add|remove|replace) (?:a|an|the) \S/i.test(request))) return []
  const follows = into ? artifact.test(into) : /^(?:(?:give|make|turn|change|improve|tweak|redesign|update|revise) it\b|(?:add|remove|replace) .+ (?:to|from|in) it[.!?]*$)/i.test(request)
  if (!offerOnly && !explicit && !(runs.at(-1) && follows)) return []
  return [...new Set(runs.filter((id): id is string => !!id))].reverse()
}

export function revisionCards<T extends {runId?: string}>(targets: string[], items: T[]) {
  return targets.flatMap(id => {
    const matches = items.filter(item => item.runId === id)
    return matches.length === 1 ? matches : []
  })
}


// Disposable browser checks supply only local advisory codes.
// Never interpolate artifact text or accept a prompt from a preview.
export function designAdvisory(codes: unknown, interaction?: unknown) {
  if (codes === undefined) codes = []
  if (!Array.isArray(codes)) return undefined
  const startup = codes.includes("startup")
  const failed = interaction === "failed" && !startup
  const placeholder = codes.includes("placeholder")
  const contrast = codes.includes("contrast")
  const clipped = codes.includes("clipped")
  if (!placeholder && !contrast && !clipped && !failed && !startup) return undefined
  const copy = placeholder && contrast
    ? "The headline looks like placeholder text and some text may be hard to read."
    : placeholder ? "The headline looks like placeholder text." : contrast ? "Some text may be hard to read." : ""
  const text = ((startup ? "This version couldn’t pass its preview checks. " : failed ? "I couldn’t verify the example result. " : "") + copy
    + (clipped ? " A heading is cut off in the split preview." : "")).trim()
  const prompt = (startup ? "Repair this version so it starts without script errors and its primary control works with visible feedback. " : failed ? "Fix the sample interaction. Check the expected result against the task, then make the visible output respond correctly to a change in the input. Keep a working example in the tool. " : "")
    + (placeholder ? "Replace placeholder headline copy with specific, truthful product copy. " : "")
    + (contrast ? "Improve text contrast for readability. " : "")
    + (clipped ? "Fit the full heading in the split preview by allowing wrapping and resizing its container. " : "")
    + "Preserve the design direction, existing interactions, and saved data."
  return {text, prompt}
}

export function selectedDesignAdvisory<T extends {id:string;runId?:string}>(
  note: {scope:string;runId:string;codes:unknown;interaction?:unknown} | undefined,
  scope: string | undefined, current: T | undefined, selectedRunId: string | undefined, items: T[],
) {
  if (!scope || note?.scope !== scope || !runId.test(note.runId) ||
    current?.runId !== note.runId || selectedRunId !== note.runId ||
    revisionCards([note.runId],items)[0]?.id !== current.id) return undefined
  const advisory = designAdvisory(note.codes,note.interaction)
  if (advisory) return {...advisory, runId:note.runId, interaction:note.interaction==="failed"||(Array.isArray(note.codes)&&note.codes.includes("startup"))?"failed":undefined}
}
