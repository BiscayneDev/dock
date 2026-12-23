import { buildRepoOverviewSpec, type CodeDocSpec, type RepoOverviewInput } from "./code-knowledge.ts"

interface Repository {
  id: number
  full_name: string
  description: string | null
  default_branch: string
}

export interface Progress {
  page: number | null
  queue: Repository[]
  indexed: number
  failed: number
  error?: string
}

export function initialProgress(): Progress {
  return { page: 1, queue: [], indexed: 0, failed: 0 }
}

// Only small allowlisted documentation blobs are considered. Drop suspect text
// before clipping it, so partial tokens or multiline private keys cannot escape.
export function safeText(text: string | null): string {
  if (!text || /\0|-----BEGIN .*PRIVATE KEY|github_pat_|gh[pousr]_|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-[\w-]{16,}|xox[baprs]-|AIza[\w-]{30}|Bearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@|(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*\S|[A-Za-z0-9_+-]{48,}/i.test(text)) return ""
  return text
}

class Throttled extends Error {
  retryAt: number
  constructor(headers: Headers) {
    super("GitHub rate limit reached. Sync will resume automatically.")
    this.retryAt = Math.max(Date.now() + (Number(headers.get("retry-after")) || 60) * 1000,
      headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset")) * 1000 : 0)
  }
}
class Unauthorized extends Error {}

async function github(token: string, path: string) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store",
  })
  if (response.status === 429 || response.status === 403 &&
    (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0")) {
    throw new Throttled(response.headers)
  }
  if (response.status === 401) throw new Unauthorized()
  return response
}

async function discover(token: string, progress: Progress) {
  const response = await github(token, `/user/repos?sort=full_name&direction=asc&per_page=100&page=${progress.page}`)
  if (!response.ok) throw new Error("Repository listing failed")
  const repos: Repository[] = await response.json()
  progress.queue = repos.map(({ id, full_name, description, default_branch }) => ({
    id, full_name, description: safeText(description).slice(0, 400), default_branch: safeText(default_branch),
  }))
  progress.page = /rel="next"/.test(response.headers.get("link") ?? "") ? Number(progress.page) + 1 : null
}

interface Entry { path: string; mode: string; sha: string; size: number }

async function overview(token: string, repo: Repository) {
  if (!Number.isSafeInteger(repo.id) || !/^[\w-]+\/[\w.-]+$/.test(repo.full_name)) throw new Error("Invalid repository")
  const base = `/repos/${repo.full_name}/git`
  async function tree(ref: string): Promise<Entry[]> {
    const response = await github(token, `${base}/trees/${encodeURIComponent(ref)}`)
    if (response.status === 409) return [] // Empty repository
    if (!response.ok) throw new Error("Cannot read repository tree")
    return (await response.json()).tree
  }
  async function read(entry?: Entry) {
    if (!entry || !/^100(644|755)$/.test(entry.mode) || !(entry.size <= 128_000)) return ""
    const response = await github(token, `${base}/blobs/${entry.sha}`)
    if (!response.ok) throw new Error("Cannot read document")
    const blob = await response.json()
    return blob.encoding === "base64" ? safeText(Buffer.from(blob.content, "base64").toString("utf8")) : ""
  }
  const entries = await tree("HEAD")
  const dirs = entries.filter(e => e.mode === "040000" && !/secret|credential|^\.|private/i.test(e.path) && safeText(e.path))
  const readme = await read(entries.find(e => /^readme(?:\.(?:md|mdx|rst|txt|markdown))?$/i.test(e.path)))
  const raw = await read(entries.find(e => e.path === "package.json"))
  let manifest: RepoOverviewInput["manifest"]
  if (raw) {
    try {
      const pkg = JSON.parse(raw)
      manifest = {
        name: typeof pkg.name === "string" ? pkg.name : undefined,
        version: typeof pkg.version === "string" ? pkg.version : undefined,
        scripts: Object.keys(pkg.scripts ?? {}),
        dependencyCount: Object.keys(pkg.dependencies ?? {}).length,
      }
    } catch { /* An invalid manifest needn't block the overview. */ }
  }
  const doc = buildRepoOverviewSpec({
    repo: repo.full_name, description: repo.description, defaultBranch: repo.default_branch,
    manifest, readme, topLevelDirs: dirs.map(e => e.path),
  }, new Date().toISOString())
  // GitHub's numeric id survives renames and transfers.
  doc.docId = `repo/github-${repo.id}/overview`
  doc.path = `${doc.docId}.md`
  const docs = dirs.find(e => e.path === "docs")
  if (docs) {
    const guides = (await tree(docs.sha)).filter(e => /^(?:readme|overview|architecture|getting[-_]started|index)\.mdx?$/i.test(e.path))
    const guide = guides.find(e => /^architecture/i.test(e.path)) ?? guides[0]
    const content = await read(guide)
    if (content) doc.body += `\n\n## docs/${guide.path}\n\n${content.slice(0, 4000)}`
  }
  return doc
}

export async function runBatch(token: string, progress: Progress, save: (doc: CodeDocSpec) => Promise<void>) {
  try {
    if (!progress.queue.length && progress.page) await discover(token, progress)
    const batch = progress.queue.slice(0, 4)
    const outcomes = await Promise.allSettled(batch.map(async repo => save(await overview(token, repo))))
    // Retry the entire idempotent batch on throttling, keeping counters consistent.
    for (const outcome of outcomes) {
      if (outcome.status === "rejected" && (outcome.reason instanceof Throttled || outcome.reason instanceof Unauthorized)) {
        throw outcome.reason
      }
    }
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") progress.indexed++
      else progress.failed++
    }
    progress.queue.splice(0, batch.length)
  } catch (error) {
    if (error instanceof Throttled) return error.retryAt
    progress.error = error instanceof Unauthorized ? "Reconnect GitHub to sync repositories." : "Could not list repositories. Check GitHub access and retry."
    progress.queue = []
  }
  return Date.now()
}
