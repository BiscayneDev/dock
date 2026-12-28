import { createHash } from "node:crypto"

// Pure validation, canonical hashing, and preview formatting for approval-gated
// GitHub write proposals (Option C). Zero repo imports so `node --test` loads it directly.

export const GITHUB_PROPOSAL_EVENT = "github_proposal" as const
export const GITHUB_EXECUTED_EVENT = "github_executed" as const

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,80}$/

export interface GithubProposedFile {
  path: string
  content: string
  diffPreview?: string
}

export interface GithubIssueProposal {
  kind: "issue"
  repo: string
  title: string
  body: string
  labels: string[]
}

export interface GithubPrProposal {
  kind: "pr"
  repo: string
  title: string
  body: string
  branchName: string
  baseBranch: string | null
  // Legacy proposals remain readable, but must be restaged to execute.
  baseRepoId?: number
  baseSha?: string
  files: GithubProposedFile[]
}

export type GithubProposal = GithubIssueProposal | GithubPrProposal

export function validateRepoSlug(raw: unknown): { ok: true; repo: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "repo must be 'owner/name'" }
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "")
  if (!REPO_SLUG_RE.test(cleaned) || cleaned.includes("..")) {
    return { ok: false, error: "repo must be a valid 'owner/name' GitHub slug" }
  }
  const [owner, name] = cleaned.split("/")
  if (owner === "." || name === ".") {
    return { ok: false, error: "repo must be a valid 'owner/name' GitHub slug" }
  }
  return { ok: true, repo: `${owner}/${name}` }
}

export function validateBranchName(raw: unknown): { ok: true; branchName: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "branchName is required" }
  const b = raw.trim().replace(/^refs\/heads\//, "")
  if (
    !SAFE_BRANCH_RE.test(b) ||
    b.includes("..") ||
    b.includes("//") ||
    b.endsWith("/") ||
    b.endsWith(".lock") ||
    b === "main" ||
    b === "master"
  ) {
    return {
      ok: false,
      error: "branchName must be a non-default feature branch (e.g. 'dock/fix-readme')",
    }
  }
  return { ok: true, branchName: b }
}

export function validateRepoFilePath(raw: unknown): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "file path must be a string" }
  const p = raw.trim().replace(/^\.\//, "")
  if (!p || p.length > 240 || p.startsWith("/") || p.endsWith("/") || p.includes("\\") || p.includes("\0")) {
    return { ok: false, error: "file path must be a relative repo path" }
  }
  const segments = p.split("/")
  if (segments.some((s) => !s || s === "." || s === ".." || s === ".git")) {
    return { ok: false, error: "file path cannot traverse '..' or '.git'" }
  }
  return { ok: true, path: p }
}

export function validateGithubIssueProposal(
  raw: unknown,
): { ok: true; value: GithubIssueProposal } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Issue proposal must be an object" }
  }
  const obj = raw as Record<string, unknown>
  const repoCheck = validateRepoSlug(obj.repo)
  if (!repoCheck.ok) return repoCheck

  const title = typeof obj.title === "string" ? obj.title.trim() : ""
  if (title.length < 3 || title.length > 200) {
    return { ok: false, error: "title must be between 3 and 200 characters" }
  }

  const body = typeof obj.body === "string" ? obj.body.trim() : ""
  if (body.length < 10 || body.length > 12_000) {
    return { ok: false, error: "body must be between 10 and 12,000 characters" }
  }

  const labels = Array.isArray(obj.labels)
    ? obj.labels
        .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
        .map((l) => l.trim().slice(0, 50))
        .slice(0, 8)
    : []

  return {
    ok: true,
    value: {
      kind: "issue",
      repo: repoCheck.repo,
      title,
      body,
      labels,
    },
  }
}

export function validateGithubPrProposal(
  raw: unknown,
): { ok: true; value: GithubPrProposal } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "PR proposal must be an object" }
  }
  const obj = raw as Record<string, unknown>
  const repoCheck = validateRepoSlug(obj.repo)
  if (!repoCheck.ok) return repoCheck

  const branchCheck = validateBranchName(obj.branchName)
  if (!branchCheck.ok) return branchCheck

  const title = typeof obj.title === "string" ? obj.title.trim() : ""
  if (title.length < 3 || title.length > 200) {
    return { ok: false, error: "title must be between 3 and 200 characters" }
  }

  const body = typeof obj.body === "string" ? obj.body.trim() : ""
  if (body.length < 10 || body.length > 12_000) {
    return { ok: false, error: "body must be between 10 and 12,000 characters" }
  }

  const baseBranch = typeof obj.baseBranch === "string" ? obj.baseBranch.trim() || null : null
  const { baseRepoId, baseSha } = obj
  const pinned = baseRepoId !== undefined || baseSha !== undefined
  if (pinned && (!baseBranch || !validBase(baseBranch) || typeof baseRepoId !== "number" ||
      !Number.isSafeInteger(baseRepoId) || baseRepoId < 1 || typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha))) {
    return { ok: false, error: "Invalid reviewed GitHub base. Restage this proposal." }
  }

  if (!Array.isArray(obj.files) || obj.files.length === 0 || obj.files.length > 8) {
    return { ok: false, error: "files must contain 1 to 8 proposed file entries" }
  }

  const seenPaths = new Set<string>()
  const files: GithubProposedFile[] = []
  for (const item of obj.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "each file entry must be { path, content }" }
    }
    const fObj = item as Record<string, unknown>
    const pathCheck = validateRepoFilePath(fObj.path)
    if (!pathCheck.ok) return pathCheck
    if (seenPaths.has(pathCheck.path)) {
      return { ok: false, error: `duplicate file path '${pathCheck.path}'` }
    }
    if (typeof fObj.content !== "string" || fObj.content.length === 0 || fObj.content.length > 128_000) {
      return { ok: false, error: `content for '${pathCheck.path}' must be 1 to 128,000 characters` }
    }
    const diffPreview =
      typeof fObj.diffPreview === "string" && fObj.diffPreview.trim()
        ? fObj.diffPreview.trim().slice(0, 1400)
        : undefined
    seenPaths.add(pathCheck.path)
    files.push({
      path: pathCheck.path,
      content: fObj.content,
      ...(diffPreview ? { diffPreview } : {}),
    })
  }

  files.sort((a, b) => a.path.localeCompare(b.path))

  return {
    ok: true,
    value: {
      kind: "pr",
      repo: repoCheck.repo,
      title,
      body,
      branchName: branchCheck.branchName,
      baseBranch,
      ...(pinned ? { baseRepoId: baseRepoId as number, baseSha: baseSha as string } : {}),
      files,
    },
  }
}

export function computeGithubProposalHash(proposal: GithubProposal): string {
  const canonical =
    proposal.kind === "issue"
      ? {
          kind: "issue",
          repo: proposal.repo.toLowerCase(),
          title: proposal.title,
          body: proposal.body,
          labels: [...proposal.labels],
        }
      : {
          kind: "pr",
          repo: proposal.repo.toLowerCase(),
          title: proposal.title,
          body: proposal.body,
          branchName: proposal.branchName,
          baseBranch: proposal.baseBranch ?? null,
          baseRepoId: proposal.baseRepoId,
          baseSha: proposal.baseSha,
          files: proposal.files.map((f) => ({ path: f.path, content: f.content })),
        }
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex")
}

export function formatGithubArtifactRef(proposal: GithubProposal): string {
  if (proposal.kind === "issue") {
    return `github:issue:${proposal.repo}`.slice(0, 500)
  }
  return `github:pr:${proposal.repo}#${proposal.branchName}`.slice(0, 500)
}

export function isGithubProposalArtifactRef(ref: string | null | undefined): boolean {
  if (typeof ref !== "string") return false
  return ref.startsWith("github:issue:") || ref.startsWith("github:pr:")
}

export interface GithubConnectorApprovalAction {
  kind: "github_proposal"
  decisionId: string
  artifactRef: string
  proposalKind: "issue" | "pr"
  repo: string
  title: string
  filesCount: number
}

export function formatGithubConnectorApprovalFields(
  proposal: GithubProposal,
  decisionId: string,
): {
  label: string
  action: string
  destination: string
  actionEnvelope: GithubConnectorApprovalAction
} {
  const artifactRef = formatGithubArtifactRef(proposal)
  if (proposal.kind === "issue") {
    const cleanBody = proposal.body.replace(/\s+/g, " ").trim()
    return {
      label: `Issue · ${proposal.repo}`.slice(0, 80),
      action: `${proposal.title}${cleanBody ? ` — ${cleanBody.slice(0, 180)}` : ""}`.slice(0, 300),
      destination: proposal.repo.slice(0, 200),
      actionEnvelope: {
        kind: "github_proposal",
        decisionId,
        artifactRef,
        proposalKind: "issue",
        repo: proposal.repo,
        title: proposal.title,
        filesCount: 0,
      },
    }
  }

  const fileNames = proposal.files.map((f) => f.path).join(", ")
  const fileNote = `${proposal.files.length} file${proposal.files.length === 1 ? "" : "s"}: ${fileNames}`
  return {
    label: `Draft PR · ${proposal.repo}`.slice(0, 80),
    action: `${proposal.title} (${fileNote})`.slice(0, 300),
    destination: `${proposal.repo}#${proposal.branchName}`.slice(0, 200),
    actionEnvelope: {
      kind: "github_proposal",
      decisionId,
      artifactRef,
      proposalKind: "pr",
      repo: proposal.repo,
      title: proposal.title,
      filesCount: proposal.files.length,
    },
  }
}

export function parseGithubConnectorAction(raw: unknown): GithubConnectorApprovalAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.kind !== "github_proposal") return null
  if (typeof obj.decisionId !== "string" || !obj.decisionId) return null
  if (typeof obj.artifactRef !== "string" || !obj.artifactRef) return null
  if (obj.proposalKind !== "issue" && obj.proposalKind !== "pr") return null
  if (typeof obj.repo !== "string" || !obj.repo) return null
  return {
    kind: "github_proposal",
    decisionId: obj.decisionId,
    artifactRef: obj.artifactRef,
    proposalKind: obj.proposalKind,
    repo: obj.repo,
    title: typeof obj.title === "string" ? obj.title : "",
    filesCount: typeof obj.filesCount === "number" ? obj.filesCount : 0,
  }
}

export function formatExecutedGithubSummaryText(executed: ExecutedGithubArtifact): string {
  const noun = executed.kind === "issue" ? `Issue #${executed.number}` : `Draft PR #${executed.number}`
  return `Approved. ${noun} opened in ${executed.repo}: ${executed.url}`
}

export function formatGithubDecisionTitle(proposal: GithubProposal): string {
  const prefix =
    proposal.kind === "issue"
      ? `Open GitHub issue in ${proposal.repo}: `
      : `Open draft PR in ${proposal.repo}: `
  return `${prefix}${proposal.title}`.slice(0, 260)
}

export function formatGithubDecisionSummary(proposal: GithubProposal): string {
  if (proposal.kind === "issue") {
    const labelLine = proposal.labels.length > 0 ? `Labels: ${proposal.labels.join(", ")}\n\n` : ""
    return `${labelLine}${proposal.body}`.slice(0, 1900)
  }

  const fileList = proposal.files
    .map((f) => `  • ${f.path} (${f.content.split("\n").length} lines)`)
    .join("\n")

  const snippetBlocks = proposal.files
    .slice(0, 3)
    .map((f) => {
      if (f.diffPreview) return f.diffPreview
      const previewLines = f.content
        .split("\n")
        .slice(0, 14)
        .map((line) => `+ ${line}`)
        .join("\n")
      return `+++ b/${f.path}\n${previewLines}`
    })
    .join("\n\n")

  const combined =
    (proposal.baseSha ? `Reviewed base: ${proposal.baseSha}\n` : "") +
    `Branch: ${proposal.branchName}${proposal.baseBranch ? ` -> ${proposal.baseBranch}` : ""}\n` +
    `Files (${proposal.files.length}):\n${fileList}\n\n` +
    `${proposal.body.slice(0, 650)}\n\n` +
    `${snippetBlocks}`

  return combined.slice(0, 1900)
}

const GITHUB_API_BASE = "https://api.github.com"
const GITHUB_TIMEOUT_MS = 15_000
const GITHUB_USER_AGENT = "Dock-Agent-Harness/1.0"

export interface PinpointScenario {
  scenario: string
  fn: string
  sources: string[]
  summary: string
}

// Only metadata from one approved synthetic scenario is eligible. This does
// not execute code or establish a passing result. The verifier must compare
// the fetched files with the approved contents before evaluating the fixture.
export function pinpointScenario(proposal: GithubProposal): PinpointScenario | null {
  if (proposal.kind !== "pr") return null
  const scenarios = proposal.files.filter(file => /^test\/pinpoint-[\w-][\w.-]*\.mjs$/.test(file.path))
  if (scenarios.length !== 1) return null
  const { path: scenario, content } = scenarios[0]
  if (scenario.length > 200 || !/["']node:assert\/strict["']/.test(content) ||
      !/["']PINPOINT_REGRESSION["']/.test(content)) return null
  const lines = content.split(/\r?\n/).map(line => line.trim())
  const functions = lines.filter(line => /^\/\/\s*@pinpoint\b/.test(line))
  const lists = lines.filter(line => /^\/\/\s*@sources\b/.test(line))
  if (functions.length !== 1 || lists.length !== 1) return null
  const fn = /^\/\/\s*@pinpoint\s+([a-zA-Z_$][\w$]{0,79})$/.exec(functions[0])?.[1]
  const sources = /^\/\/\s*@sources\s+(.+)$/.exec(lists[0])?.[1].split(/\s+/)
  if (!fn || !sources || sources.length > 8 || new Set(sources).size !== sources.length) return null
  if (sources.some(path => path === scenario || path.length > 200 ||
      !/^(?:[\w-][\w.-]*\/){0,12}[\w-][\w.-]*\.[cm]?[jt]s$/.test(path) ||
      path.split("/").includes("node_modules"))) return null
  if (!proposal.files.some(file => sources.includes(file.path))) return null
  const summary = /[_$]/.test(fn) ? "Builder regression check" : "Builder regression check for " + fn
  return { scenario, fn, sources, summary }
}

export interface ExecutedGithubArtifact {
  kind: "issue" | "pr"
  repo: string
  number: number
  url: string
  branch?: string
  base?: string
  fix?: string
  pinpoint?: PinpointScenario | null
}

async function ghJson<T>(
  fetchFn: typeof fetch,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  const res = await fetchFn(`${GITHUB_API_BASE}${path}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": GITHUB_USER_AGENT,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  })

  const rawText = await res.text()
  let parsed: unknown = null
  try {
    parsed = rawText ? JSON.parse(rawText) : null
  } catch {
    parsed = null
  }

  if (!res.ok) {
    const apiMsg =
      parsed && typeof parsed === "object" && typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : rawText.slice(0, 200) || `HTTP ${res.status}`
    return { ok: false, status: res.status, error: `GitHub API (${res.status}): ${apiMsg}` }
  }

  return { ok: true, status: res.status, data: parsed as T }
}

function validBase(branch: string): boolean {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,254}$/.test(branch) &&
    !branch.includes("..") && !branch.includes("//") && !branch.endsWith("/")
}

/** Resolve at staging before reading any file for an edit. Never accept a model's pin. */
export async function resolveGithubPrBase(
  repo: string, branch: string | null, token: string, fetchFn: typeof fetch = fetch,
) {
  const slug = validateRepoSlug(repo)
  if (!slug.ok || slug.repo !== repo) throw new Error("Invalid repository")
  const read = { cache: "no-store", redirect: "error" } as const
  const info = await ghJson<{ id: number; full_name: string; default_branch: string }>(
    fetchFn, token, `/repos/${repo}`, read,
  )
  if (!info.ok) throw new Error(info.error)
  const baseRepoId = info.data?.id
  if (!Number.isSafeInteger(baseRepoId) || baseRepoId < 1 || info.data.full_name?.toLowerCase() !== repo.toLowerCase())
    throw new Error("Repository identity unavailable. Restage this proposal.")
  const baseBranch = branch?.trim() || info.data.default_branch
  if (typeof baseBranch !== "string" || !validBase(baseBranch)) throw new Error("Invalid base branch")
  const ref = await ghJson<{ object: { sha: string } }>(
    fetchFn, token, `/repos/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`, read,
  )
  if (!ref.ok) throw new Error(ref.error)
  const baseSha = ref.data?.object?.sha
  if (typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("Invalid base commit")
  return { baseRepoId, baseBranch, baseSha }
}

// Approval is durable even if the resulting GitHub write cannot be confirmed.
export const githubUnknown = {
  code: "github_outcome_unknown",
  error: "GitHub outcome unknown. Approval is locked. Check the reviewed branch and pull requests before restaging.",
}
export class GithubWriteUnknown extends Error {
  constructor() { super(githubUnknown.error) }
}

type PrSide = { ref: string; sha: string; repo: { id: number; full_name: string } }
type DraftProof = {
  number: number; html_url: string; title: string; body: string; draft: boolean
  state: string; merged_at: string | null; head: PrSide; base: PrSide
}

export async function executeApprovedGithubProposal(
  proposal: GithubProposal,
  opts: { token?: string | null; allowEnvFallback?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<ExecutedGithubArtifact> {
  const allowEnv = opts.allowEnvFallback ?? opts.token === undefined
  const rawToken =
    typeof opts.token === "string" && opts.token.trim()
      ? opts.token
      : allowEnv
        ? (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "")
        : ""
  const token = rawToken.trim()
  if (!token) {
    throw new Error(
      "GitHub is not connected on this workspace. Connect a repo-scoped GitHub token in Settings -> Connections to execute approved GitHub actions.",
    )
  }
  const fetchFn = opts.fetchImpl ?? fetch

  if (proposal.kind === "issue") {
    const created = await ghJson<{ number: number; html_url: string }>(
      fetchFn,
      token,
      `/repos/${proposal.repo}/issues`,
      {
        method: "POST",
        body: JSON.stringify({
          title: proposal.title,
          body: proposal.body,
          ...(proposal.labels.length > 0 ? { labels: proposal.labels } : {}),
        }),
      },
    )
    if (!created.ok) throw new Error(created.error)
    return {
      kind: "issue",
      repo: proposal.repo,
      number: created.data.number,
      url: created.data.html_url,
    }
  }

  const { baseBranch, baseSha: baseCommitSha, baseRepoId } = proposal
  if (!baseBranch || !baseCommitSha || !baseRepoId) throw new Error("Missing reviewed base. Restage this proposal.")
  const current = await resolveGithubPrBase(proposal.repo, baseBranch, token, fetchFn)
  if (current.baseRepoId !== baseRepoId || current.baseSha !== baseCommitSha || current.baseBranch !== baseBranch)
    throw new Error("GitHub repository or branch changed. Restage the edits on the current base for review.")

  const { repo, branchName, title, body } = proposal
  const read = { cache: "no-store", redirect: "error" } as const
  const get = <T>(path: string) => ghJson<T>(fetchFn, token, `/repos/${repo}${path}`, read)
  const post = <T>(path: string, payload: unknown) => ghJson<T>(fetchFn, token, `/repos/${repo}${path}`, {
    ...read, method: "POST", body: JSON.stringify(payload),
  })
  const history = (name: string) => {
    const head = encodeURIComponent(repo.split("/")[0] + ":" + name)
    return get<DraftProof[]>(`/pulls?state=all&head=${head}&per_page=2`)
  }
  type Ref = { ref: string; object: { sha: string } }
  const feature = (name: string) => get<Ref>(`/git/ref/heads/${encodeURIComponent(name)}`)
  const ref = `refs/heads/${branchName}`
  const sha = /^[0-9a-f]{40}$/
  const baseCommit = await get<{ tree: { sha: string } }>(`/git/commits/${baseCommitSha}`)
  if (!baseCommit.ok) throw new Error(baseCommit.error)
  if (!sha.test(baseCommit.data?.tree?.sha)) throw new Error("Invalid base tree")

  // Never adopt an earlier attempt or another author's work, even after branch deletion.
  const hash = computeGithubProposalHash(proposal)
  // Older workers could have used a suffixed branch before losing the response.
  for (const name of [branchName, branchName + "-" + hash.slice(0, 6)]) {
    const [prior, existing] = await Promise.all([history(name), feature(name)])
    if (existing.ok || (prior.ok && Array.isArray(prior.data) && prior.data.length)) throw new GithubWriteUnknown()
    if (existing.status !== 404 || !prior.ok || !Array.isArray(prior.data)) throw new Error("Cannot check GitHub branch history")
  }

  // Only the current claim can prove which commit came from the reviewed file bytes.
  // From the first POST onward even a timeout is unsafe to roll back to pending.
  try {
    const tree = await post<{ sha: string }>("/git/trees", {
      base_tree: baseCommit.data.tree.sha,
      tree: proposal.files.map(({ path, content }) => ({ path, mode: "100644", type: "blob", content })),
    })
    if (!tree.ok || tree.status !== 201 || !sha.test(tree.data.sha)) throw new GithubWriteUnknown()
    const message = title + "\n\nDock-Proposal: " + hash
    const commit = await post<{ sha: string }>("/git/commits", {
      message, tree: tree.data.sha, parents: [baseCommitSha],
    })
    if (!commit.ok || commit.status !== 201 || !sha.test(commit.data.sha)) throw new GithubWriteUnknown()
    const fix = commit.data.sha
    const branch = await post<Ref>("/git/refs", { ref, sha: fix })
    if (!branch.ok || branch.status !== 201 || branch.data.ref !== ref || branch.data.object.sha !== fix)
      throw new GithubWriteUnknown()

    const ack = await post<{ number: number }>("/pulls", {
      title, body, head: branchName, base: baseBranch, draft: true,
    }).catch(() => null)

    // A lost response permits reads only. Check even a 201 against current GitHub state.
    const [list, live, pin, saved] = await Promise.all([
      history(branchName), feature(branchName), resolveGithubPrBase(repo, baseBranch, token, fetchFn),
      get<{ sha: string; tree: { sha: string }; parents: { sha: string }[]; message: string }>(`/git/commits/${fix}`),
    ])
    if (!list.ok || !Array.isArray(list.data) || list.data.length !== 1 ||
        !live.ok || live.data.ref !== ref || live.data.object.sha !== fix ||
        pin.baseRepoId !== baseRepoId || pin.baseSha !== baseCommitSha ||
        !saved.ok || saved.data.sha !== fix || saved.data.tree.sha !== tree.data.sha ||
        saved.data.message !== message || saved.data.parents.length !== 1 || saved.data.parents[0].sha !== baseCommitSha)
      throw new GithubWriteUnknown()
    const pr = list.data[0]
    const matches = (side: PrSide, name: string, expected: string) =>
      side.ref === name && side.sha === expected && side.repo.id === baseRepoId &&
      side.repo.full_name.toLowerCase() === repo.toLowerCase()
    const url = `https://github.com/${repo}/pull/${pr.number}`
    if (!Number.isSafeInteger(pr.number) || pr.number < 1 || pr.html_url !== url ||
        (ack && (!ack.ok || ack.status !== 201 || ack.data.number !== pr.number)) ||
        pr.state !== "open" || pr.merged_at !== null || pr.draft !== true || pr.title !== title ||
        pr.body !== body || !matches(pr.head, branchName, fix) || !matches(pr.base, baseBranch, baseCommitSha))
      throw new GithubWriteUnknown()
    return { kind: "pr", repo, number: pr.number, url, branch: branchName, base: baseCommitSha,
      fix, pinpoint: pinpointScenario(proposal) }
  } catch {
    throw new GithubWriteUnknown()
  }
}

// Builder sometimes writes transpiled .js imports for a source-only fixture.
// Canonicalize the draft before review and hashing. Never rewrite approved code.
export function pinpointDraft(text: string) {
  if (!text.includes("PINPOINT_REGRESSION") || !/^\/\/ @pinpoint \w+/m.test(text)) return text
  const lists = [...text.matchAll(/^\/\/ @sources ([\w./ -]+)\r?$/gm)]
  if (lists.length !== 1) return text
  const paths = new Set(lists[0][1].trim().split(/\s+/))
  return text
    .replace(/^import \{\s*strict as assert\s*\} from ["']node:assert["']/gm, 'import assert from "node:assert/strict"')
    .replace(/^(import [^;\n]+ from ["']\.\.\/)([\w./-]+)(["'])/gm, (original, prefix, path, quote) => {
      if (paths.has(path)) return original
      const stem = path.replace(/\.js$/, "")
      const matches = [stem + ".ts", stem + ".js", stem + ".mjs"].filter(candidate => paths.has(candidate))
      return matches.length === 1 ? prefix + matches[0] + quote : original
    })
}
