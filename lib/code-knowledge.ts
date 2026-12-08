/**
 * Code → knowledge documents. Pure module: no runtime imports, no I/O.
 *
 * Two document kinds per workspace repo:
 *   repo/overview      — what the codebase is (README, package manifest, top-level layout)
 *   repo/pr-<number>   — one merged pull request: intent, files touched, size
 * Both are generated (unverified) and refreshed in place by doc id.
 */

export interface RepoOverviewInput {
  repo: string
  description?: string | null
  defaultBranch?: string | null
  readme?: string | null
  manifest?: { name?: string; version?: string; scripts?: string[]; dependencyCount?: number } | null
  topLevelDirs?: string[]
}

export interface PullRequestInput {
  repo: string
  number: number
  title: string
  body?: string | null
  author?: string | null
  mergedAt?: string | null
  baseBranch?: string | null
  url?: string | null
  files?: Array<{ path: string; additions?: number; deletions?: number; status?: string }>
}

export interface CodeDocSpec {
  docId: string
  path: string
  frontmatter: Record<string, unknown>
  body: string
}

function clip(value: string | null | undefined, max: number): string {
  const text = (value ?? "").trim()
  if (!text) return ""
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function dateAfter(nowIso: string, days: number): string {
  return new Date(Date.parse(nowIso) + days * 86_400_000).toISOString().slice(0, 10)
}

function baseFrontmatter(params: {
  title: string
  description: string
  tags: string[]
  nowIso: string
  staleDays: number
  sources: Array<Record<string, unknown>>
  extensions: Record<string, unknown>
}): Record<string, unknown> {
  return {
    type: "domain",
    title: clip(params.title, 160),
    description: clip(params.description, 240),
    resource: null,
    tags: params.tags,
    status: "active",
    timestamp: null,
    stale_after: dateAfter(params.nowIso, params.staleDays),
    superseded_by: null,
    generated: { by: "agent:dock-sync", at: params.nowIso, extensions: {} },
    verified: [],
    sources: params.sources,
    extensions: params.extensions,
  }
}

export function buildRepoOverviewSpec(input: RepoOverviewInput, nowIso: string): CodeDocSpec {
  const repo = input.repo.trim()
  const readme = clip(input.readme, 4000)
  const manifest = input.manifest
  const dirs = (input.topLevelDirs ?? []).filter(Boolean).slice(0, 30)
  const scripts = (manifest?.scripts ?? []).slice(0, 20)

  const body = [
    `# ${repo}`,
    "",
    input.description ? `> ${clip(input.description, 400)}` : "> _No repository description._",
    "",
    "## Manifest",
    `- **Default branch:** ${input.defaultBranch || "unknown"}`,
    manifest?.name ? `- **Package:** ${manifest.name}${manifest.version ? `@${manifest.version}` : ""}` : null,
    manifest?.dependencyCount !== undefined ? `- **Dependencies:** ${manifest.dependencyCount}` : null,
    scripts.length > 0 ? `- **Scripts:** ${scripts.join(", ")}` : null,
    "",
    dirs.length > 0 ? "## Top-level layout" : null,
    ...(dirs.length > 0 ? dirs.map((dir) => `- \`${dir}/\``) : []),
    "",
    readme ? "## README" : null,
    readme || null,
    "",
    "---",
    `Synced ${nowIso} from the workspace GitHub connection.`,
  ]
    .filter((item): item is string => item !== null)
    .join("\n")

  return {
    docId: "repo/overview",
    path: "repo/overview.md",
    frontmatter: baseFrontmatter({
      title: `Repo: ${repo}`,
      description: `What the ${repo} codebase is, how it is laid out, and how it runs.`,
      tags: ["code", "repo"],
      nowIso,
      staleDays: 30,
      sources: [
        {
          id: repo,
          resource: `github:${repo}`,
          title: repo,
          author: null,
          usage_count: null,
          last_modified: null,
          extensions: { type: "repo" },
        },
      ],
      extensions: { repo },
    }),
    body,
  }
}

export function buildPullRequestDocSpec(input: PullRequestInput, nowIso: string): CodeDocSpec {
  const repo = input.repo.trim()
  const number = Math.max(1, Math.trunc(input.number))
  const title = clip(input.title, 160) || `PR #${number}`
  const files = (input.files ?? []).slice(0, 40)
  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  const bodyText = clip(input.body, 3000)

  const body = [
    `# PR #${number}: ${title}`,
    "",
    `- **Repo:** ${repo}`,
    `- **Author:** ${input.author || "unknown"}`,
    `- **Merged:** ${input.mergedAt || "unknown"}`,
    `- **Base:** ${input.baseBranch || "unknown"}`,
    input.url ? `- **Link:** ${input.url}` : null,
    `- **Diff size:** +${additions} / −${deletions} across ${files.length}${files.length === 40 ? "+" : ""} files`,
    "",
    bodyText ? "## Intent" : null,
    bodyText || null,
    "",
    files.length > 0 ? "## Files" : null,
    ...(files.length > 0
      ? files.map(
          (file) =>
            `- \`${file.path}\` (${file.status ?? "modified"}, +${file.additions ?? 0}/−${file.deletions ?? 0})`,
        )
      : []),
    "",
    "---",
    `Synced ${nowIso} from GitHub.`,
  ]
    .filter((item): item is string => item !== null)
    .join("\n")

  return {
    docId: `repo/pr-${number}`,
    path: `repo/pr-${number}.md`,
    frontmatter: baseFrontmatter({
      title: `PR #${number}: ${title}`,
      description: clip(input.body || `Merged change in ${repo}: ${title}`, 240),
      tags: ["code", "pr"],
      nowIso,
      staleDays: 180,
      sources: [
        {
          id: null,
          resource: `github:${repo}#pull/${number}`,
          title,
          author: input.author ? `github:${input.author}` : null,
          usage_count: null,
          last_modified: input.mergedAt ?? null,
          extensions: { type: "pull_request" },
        },
      ],
      extensions: { repo, number },
    }),
    body,
  }
}
