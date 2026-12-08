import type { SupabaseClient } from "@supabase/supabase-js"
import { loadProfile, loadRules } from "@/lib/onboarding-server"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import { buildDocFields, supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { buildStrategyDocSpec, type StrategyBriefInput, type StrategyGoalInput } from "@/lib/strategy-knowledge"
import {
  buildPullRequestDocSpec,
  buildRepoOverviewSpec,
  type PullRequestInput,
} from "@/lib/code-knowledge"

// Server-side knowledge sync: strategy (profile + rules + goals + briefs) and code (repo overview
// + merged pull requests) are reconciled into the workspace's OKF knowledge base. Every write goes
// through buildDocFields, so a malformed document fails at the boundary instead of landing.

export type SyncTarget = "strategy" | "code" | "all"

export interface SyncResult {
  ok: boolean
  strategy?: { docId: string; updatedAt: string } | null
  code?: {
    repo: string | null
    overview: string | null
    pullRequests: number
    skipped: number
  }
  errors: string[]
}

const GH_TIMEOUT_MS = 12_000

async function ghJson<T>(token: string, url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

async function ghText(token: string, url: string, accept: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: accept },
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  }
}

async function writeDoc(
  admin: SupabaseClient,
  workspaceId: string,
  ownerId: string,
  spec: { docId: string; path: string; frontmatter: Record<string, unknown>; body: string },
  nowIso: string,
): Promise<string> {
  const built = buildDocFields({
    docId: spec.docId,
    path: spec.path,
    // The pure builders return an OKF-shaped object; the schema validates it at this boundary.
    frontmatter: spec.frontmatter as unknown as Parameters<typeof buildDocFields>[0]["frontmatter"],
    body: spec.body,
    now: Date.parse(nowIso),
  })
  await supabaseKnowledgeRepo(admin).putDoc({ ...built, workspace_id: workspaceId, owner_id: ownerId })
  return built.doc_id
}

async function syncStrategy(
  admin: SupabaseClient,
  workspaceId: string,
  ownerId: string,
  nowIso: string,
): Promise<string> {
  const [{ data: workspace }, profile, rules, goalsResult, briefsResult] = await Promise.all([
    admin.from("workspaces").select("building, main_goal").eq("id", workspaceId).maybeSingle(),
    loadProfile(admin, workspaceId).catch(() => null),
    loadRules(admin, workspaceId, null).catch(() => []),
    admin.from("goals").select("data").eq("workspace_id", workspaceId).order("updated_at", { ascending: false }).limit(10),
    admin
      .from("project_briefs")
      .select("goal, state, output_summary, decided_at")
      .eq("workspace_id", workspaceId)
      .in("state", ["approved", "running", "succeeded"])
      .order("decided_at", { ascending: false, nullsFirst: false })
      .limit(5),
  ])

  const goals: StrategyGoalInput[] = ((goalsResult.data ?? []) as Array<{ data: unknown }>).map((row) => {
    const goal = (row.data ?? {}) as Record<string, unknown>
    return {
      title: typeof goal.title === "string" ? goal.title : "Untitled goal",
      status: typeof goal.status === "string" ? goal.status : null,
      priority: typeof goal.priority === "string" ? goal.priority : null,
    }
  })

  const briefs: StrategyBriefInput[] = ((briefsResult.data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    goal: typeof row.goal === "string" ? row.goal : "",
    state: typeof row.state === "string" ? row.state : null,
    summary: typeof row.output_summary === "string" ? row.output_summary : null,
    decidedAt: typeof row.decided_at === "string" ? row.decided_at : null,
  }))

  const spec = buildStrategyDocSpec(
    {
      building: (workspace?.building as string | null) ?? null,
      mainGoal: (workspace?.main_goal as string | null) ?? null,
      profile: profile
        ? {
            goal: profile.goal,
            source: profile.source.choice ?? profile.source.other ?? profile.source.repo,
            story: profile.story.choice ?? profile.story.other,
            stage: profile.stage.choice ?? profile.stage.other,
            direction: profile.direction.choice ?? profile.direction.other,
            customer: profile.customer.choice ?? profile.customer.other,
            pricing: profile.pricing.choice ?? profile.pricing.other,
            payment: profile.pricing.payment,
            acquisition: profile.acquisition.choice ?? profile.acquisition.other,
          }
        : null,
      rules: rules.filter((rule) => rule.enabled).map((rule) => rule.text),
      goals,
      briefs,
    },
    nowIso,
  )

  return writeDoc(admin, workspaceId, ownerId, spec, nowIso)
}

async function syncCode(
  admin: SupabaseClient,
  workspaceId: string,
  ownerId: string,
  nowIso: string,
  sinceDays: number,
): Promise<SyncResult["code"]> {
  const result: NonNullable<SyncResult["code"]> = { repo: null, overview: null, pullRequests: 0, skipped: 0 }
  const config = await resolveWorkspaceGithubRuntimeConfig(admin, { workspaceId, ownerId })
  const repo = config.defaultRepo?.trim() ?? ""
  const token = config.token?.trim() ?? ""
  if (!repo || !token) return result
  result.repo = repo

  const meta = await ghJson<{ description?: string | null; default_branch?: string }>(
    token,
    `https://api.github.com/repos/${repo}`,
  )

  const readme = await ghText(token, `https://api.github.com/repos/${repo}/readme`, "application/vnd.github.raw")
  const manifestRaw = await ghJson<{ content?: string; encoding?: string }>(
    token,
    `https://api.github.com/repos/${repo}/contents/package.json`,
  )
  let manifest: { name?: string; version?: string; scripts?: string[]; dependencyCount?: number } | null = null
  if (manifestRaw?.content) {
    try {
      const parsed = JSON.parse(Buffer.from(manifestRaw.content, "base64").toString("utf8")) as Record<string, unknown>
      manifest = {
        name: typeof parsed.name === "string" ? parsed.name : undefined,
        version: typeof parsed.version === "string" ? parsed.version : undefined,
        scripts: parsed.scripts && typeof parsed.scripts === "object" ? Object.keys(parsed.scripts as object) : undefined,
        dependencyCount:
          parsed.dependencies && typeof parsed.dependencies === "object"
            ? Object.keys(parsed.dependencies as object).length
            : undefined,
      }
    } catch {
      manifest = null
    }
  }

  const tree = await ghJson<{ tree?: Array<{ path?: string; type?: string }> }>(
    token,
    `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(meta?.default_branch ?? "main")}`,
  )
  const topLevelDirs = (tree?.tree ?? [])
    .filter((entry) => entry.type === "tree" && typeof entry.path === "string")
    .map((entry) => entry.path as string)

  const overviewSpec = buildRepoOverviewSpec(
    {
      repo,
      description: meta?.description ?? null,
      defaultBranch: meta?.default_branch ?? null,
      readme,
      manifest,
      topLevelDirs,
    },
    nowIso,
  )
  result.overview = await writeDoc(admin, workspaceId, ownerId, overviewSpec, nowIso)

  const since = new Date(Date.parse(nowIso) - sinceDays * 86_400_000).toISOString()
  const pulls = await ghJson<
    Array<{
      number?: number
      title?: string
      body?: string | null
      user?: { login?: string }
      merged_at?: string | null
      base?: { ref?: string }
      html_url?: string
    }>
  >(token, `https://api.github.com/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=20`)

  for (const pull of pulls ?? []) {
    if (!pull?.number || !pull.merged_at) continue
    if (Date.parse(pull.merged_at) < Date.parse(since)) {
      result.skipped += 1
      continue
    }
    const files = await ghJson<Array<{ filename?: string; additions?: number; deletions?: number; status?: string }>>(
      token,
      `https://api.github.com/repos/${repo}/pulls/${pull.number}/files?per_page=50`,
    )
    const input: PullRequestInput = {
      repo,
      number: pull.number,
      title: pull.title ?? `PR #${pull.number}`,
      body: pull.body ?? null,
      author: pull.user?.login ?? null,
      mergedAt: pull.merged_at,
      baseBranch: pull.base?.ref ?? null,
      url: pull.html_url ?? null,
      files: (files ?? [])
        .filter((file) => typeof file.filename === "string")
        .map((file) => ({
          path: file.filename as string,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
          status: file.status ?? undefined,
        })),
    }
    const spec = buildPullRequestDocSpec(input, nowIso)
    await writeDoc(admin, workspaceId, ownerId, spec, nowIso)
    result.pullRequests += 1
  }

  return result
}

export async function syncWorkspaceKnowledge(params: {
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  target?: SyncTarget
  sinceDays?: number
}): Promise<SyncResult> {
  const target: SyncTarget = params.target ?? "all"
  const nowIso = new Date().toISOString()
  const sinceDays = Math.max(1, Math.min(30, Math.trunc(params.sinceDays ?? 7)))
  const result: SyncResult = { ok: true, errors: [] }

  if (target === "strategy" || target === "all") {
    try {
      const docId = await syncStrategy(params.admin, params.workspaceId, params.ownerId, nowIso)
      result.strategy = { docId, updatedAt: nowIso }
    } catch (error) {
      result.ok = false
      result.errors.push(`strategy: ${error instanceof Error ? error.message : "failed"}`)
    }
  }

  if (target === "code" || target === "all") {
    try {
      result.code = await syncCode(params.admin, params.workspaceId, params.ownerId, nowIso, sinceDays)
    } catch (error) {
      result.ok = false
      result.errors.push(`code: ${error instanceof Error ? error.message : "failed"}`)
    }
  }

  return result
}
