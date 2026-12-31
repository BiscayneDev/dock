// Caller authenticates the owner and checks the latest revision against current output.
type Rating = 'useful' | 'change' | 'withdraw'
export type WorkReviewRow = {
  workspace_id: string
  run_id: string
  actor_id: string
  revision: number
  rating: Rating
  lesson: string | null
  share: boolean
  output_hash: string | null
}

type Scope = { version: 1; workspace: string; run: string; revision: number; training: false }
export type WorkReviewEvent = Scope & (
  | { rating: 'withdraw' }
  | { rating: 'useful' | 'change'; lesson: string; outputHash: string }
)

// Mirror Loft teacher/index.mjs for the standalone Dock copy. This filter cannot prove anonymity.
const sensitive = [
  /[^\s@]+@[^\s@]+/u,
  /(?:\d[ ().+\-]*){9,}/,
  /\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza|eyJ)[\w.-]+/i,
  /\bbearer\s+\S|-----BEGIN [A-Z ]*PRIVATE KEY|:\/\/[^\s/]+:[^\s/]+@/i,
  /(?:password|passwd|secret|token|api[ _-]?key|authorization|ssn|address|full name)["']?\s*[:=]/i,
]

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid or unsafe work review')
}

const validId = (v: string) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v)

// PostgreSQL UUIDs identify one run regardless of spelling. Opaque IDs are case-sensitive.
export function canonicalRunId(id: string): string {
  check(validId(id))
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : id
}

function scope(workspace: string, run: string, revision: number, expected: string): Scope {
  check(validId(workspace) && workspace === expected)
  check(Number.isInteger(revision) && revision > 0 && revision <= 2147483647)
  return { version: 1, workspace, run: canonicalRunId(run), revision, training: false }
}

function project(base: Scope, rating: Rating, lesson: string | null, hash: string | null,
                 shared: boolean): WorkReviewEvent {
  check(typeof shared === 'boolean')
  if (rating === 'withdraw') {
    check(!shared && lesson === null && hash === null)
    return { ...base, rating }
  }
  check(rating === 'useful' || rating === 'change')
  check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
  check(lesson === null || (typeof lesson === 'string' && Array.from(lesson).length <= 500))
  if (!shared && rating === 'useful') return { ...base, rating: 'withdraw' }
  check(lesson !== null && Array.from(lesson.trim()).length >= 6)
  if (!shared) return { ...base, rating: 'withdraw' }
  const normalized = lesson.normalize('NFKC')
  check(!/[\p{Cf}\p{Cs}]/u.test(normalized) && !sensitive.some(pattern => pattern.test(normalized)))
  return { ...base, rating, lesson, outputHash: hash }
}

export function projectWorkReview(row: WorkReviewRow, workspaceId: string): WorkReviewEvent {
  check(Object.getPrototypeOf(row) === Object.prototype && validId(row.actor_id))
  return project(scope(row.workspace_id, row.run_id, row.revision, workspaceId),
    row.rating, row.lesson, row.output_hash, row.share)
}

// Retain tombstones across folds. All conflicting revisions fail, regardless of input order.
export function foldWorkReviews(events: readonly WorkReviewEvent[], workspaceId: string): WorkReviewEvent[] {
  check(Array.isArray(events) && validId(workspaceId))
  const seen = new Map<string, string>()
  const latest = new Map<string, WorkReviewEvent>()
  for (const event of events) {
    check(Object.getPrototypeOf(event) === Object.prototype && event.version === 1 && event.training === false)
    const base = scope(event.workspace, event.run, event.revision, workspaceId)
    const clean = event.rating === 'withdraw'
      ? project(base, 'withdraw', null, null, false)
      : project(base, event.rating, event.lesson, event.outputHash, true)
    check(Object.keys(event).length === Object.keys(clean).length)
    const key = clean.run + '/' + clean.revision
    const payload = JSON.stringify(clean)
    if (seen.has(key) && seen.get(key) !== payload) throw new Error('Conflicting work review revision')
    seen.set(key, payload)
    if ((latest.get(clean.run)?.revision ?? 0) < clean.revision) latest.set(clean.run, clean)
  }
  return [...latest.values()].sort((a, b) => a.run < b.run ? -1 : a.run > b.run ? 1 : 0)
}
