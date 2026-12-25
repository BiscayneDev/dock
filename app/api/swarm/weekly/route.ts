import { weeklyReadContext } from "@/lib/tinker/access"
import { NextResponse } from "next/server"
import { assistantContext, type AssistantContext } from "@/lib/assistant-store"
import { isInstanceOwnerEmail } from "@/lib/owner-gate"
import { adminClient } from "@/lib/tenancy"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import { createBriefs, maxBriefBudgetCents } from "@/lib/briefs-store"
import {
  weeklyProposal,
  pickProjects,
  weeklyBudget,
  type ReviewProject,
} from "@/lib/weekly-review"

export const dynamic = "force-dynamic"
const failure = (error: string, status: number) =>
  NextResponse.json({ error }, { status })

async function choices(ctx: AssistantContext, ids?: unknown) {
  const { data, error } = await ctx.supabase
    .from("projects")
    .select("id,name,goal,updated_at,created_at")
    .eq("workspace_id", ctx.workspaceId)
    .order("updated_at", { ascending: false })
    .limit(100)
  if (error) throw new Error("Workspace projects unavailable")
  const projects: ReviewProject[] = (data ?? []).map((p) => ({
    source: "Dock",
    id: "dock:" + p.id,
    name: p.name,
    detail: p.goal || "",
    updated: p.updated_at || p.created_at || "",
  }))
  let github = "Connect GitHub in Settings to include repositories."
  try {
    const instanceOwner = isInstanceOwnerEmail(
      ctx.email,
      process.env.DOCK_OWNER_EMAIL,
    )
    const config = await resolveWorkspaceGithubRuntimeConfig(adminClient(), {
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      ownerEmailHint: ctx.email,
      isOwnerHint: instanceOwner,
    })
    if (!config.token && !instanceOwner) return { projects, github }
    const path = config.token
      ? "user/repos?sort=pushed&affiliation=owner&per_page=60"
      : "users/BiscayneDev/repos?sort=pushed&per_page=60"
    const res = await fetch("https://api.github.com/" + path, {
      cache: "no-store",
      signal: AbortSignal.timeout(9000),
      headers: {
        Accept: "application/vnd.github+json",
        ...(config.token ? { Authorization: "Bearer " + config.token } : {}),
      },
    })
    if (!res.ok) throw Error()
    for (const repo of await res.json()) {
      if (repo.archived || repo.fork || !repo.full_name || !repo.id) continue
      projects.push({
        source: "GitHub",
        id: "gh:" + repo.id,
        name: repo.full_name,
        updated: repo.pushed_at || "",
        detail: [
          repo.language,
          repo.description,
          repo.open_issues_count + " open issues and PRs",
        ]
          .filter(Boolean)
          .join(" · "),
      })
    }
    if (Array.isArray(ids) && ids.length <= 4) {
      const since = new Date(Date.now() - 7 * 86400000).toISOString()
      await Promise.all(
        projects
          .filter((p) => p.source === "GitHub" && ids.includes(p.id))
          .map(async (p) => {
            try {
              const path = p.name.split("/").map(encodeURIComponent).join("/")
              const response = await fetch(
                "https://api.github.com/repos/" +
                  path +
                  "/commits?per_page=30&since=" +
                  encodeURIComponent(since),
                {
                  cache: "no-store",
                  signal: AbortSignal.timeout(6000),
                  headers: {
                    Accept: "application/vnd.github+json",
                    ...(config.token
                      ? { Authorization: "Bearer " + config.token }
                      : {}),
                  },
                },
              )
              if (!response.ok) return
              const commits = await response.json()
              const subjects = commits
                .slice(0, 2)
                .map((c: { commit: { message: string } }) =>
                  c.commit.message.split("\n")[0].slice(0, 65),
                )
                .join(" / ")
              p.detail =
                commits.length +
                (commits.length === 30 ? "+" : "") +
                (commits.length === 1 ? " commit" : " commits") +
                " on default branch in 7 days · " +
                [subjects, p.detail].filter(Boolean).join(" · ")
            } catch {
              /* Keep repository metadata if commit history is unavailable. */
            }
          }),
      )
    }
    github = config.token
      ? ""
      : "Showing public BiscayneDev repositories. Connect GitHub in Settings for private projects."
  } catch {
    github = "GitHub is unavailable. Check your connection in Settings."
  }
  projects.sort((a, b) => b.updated.localeCompare(a.updated))
  return { projects, github }
}

export async function GET(request: Request) {
  const ctx = await weeklyReadContext(request, assistantContext)
  if (!ctx) return failure("Sign in to Dock.", 401)
  if (ctx.role !== "owner")
    return failure("Weekly reviews require the workspace owner.", 403)
  try {
    return NextResponse.json(await choices(ctx), {
      headers: { "Cache-Control": "private, no-store" },
    })
  } catch {
    return failure("Could not load workspace projects.", 503)
  }
}

export async function POST(request: Request) {
  const ctx = await assistantContext()
  if (!ctx) return failure("Sign in to Dock.", 401)
  if (ctx.role !== "owner")
    return failure("Only the owner can propose a weekly review.", 403)
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return failure("Expected JSON", 415)
  if (maxBriefBudgetCents() < weeklyBudget)
    return failure(
      "The workspace budget is below the weekly review budget.",
      409,
    )
  const body = await request.json().catch(() => null)
  try {
    const selected = pickProjects(
      body?.ids,
      (await choices(ctx, body?.ids)).projects,
    )
    if (!selected)
      return failure(
        "Choose two to four available projects. Refresh if the list changed.",
        400,
      )
    const proposal = weeklyProposal(
      selected,
      new Date().toISOString().slice(0, 10),
    )
    const [brief] = await createBriefs(
      ctx.supabase,
      { workspaceId: ctx.workspaceId, ownerId: ctx.userId },
      {
        projectId: null,
        conversationId: null,
        proposals: [proposal],
        defaultAgentKey: "scout",
      },
    )
    return NextResponse.json({ id: brief.id }, { status: 201 })
  } catch {
    return failure(
      "Could not confirm the brief. Check Swarms before trying again.",
      503,
    )
  }
}
