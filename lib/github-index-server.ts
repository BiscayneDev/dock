import type { SupabaseClient } from "@supabase/supabase-js"
import { resolveWorkspaceGithubRuntimeConfig } from "./github-connect-server.ts"
import { initialProgress, runBatch, type Progress } from "./github-index.ts"
import { buildDocFields, supabaseKnowledgeRepo } from "./knowledge-store.ts"

type Scope = { workspaceId: string; ownerId: string }
interface Job {
  connection: string
  done: boolean
  progress: Progress
  available_at: string
  updated_at: string
}

function status(connected: boolean, job: Job | null) {
  const progress = job?.progress
  const indexed = progress?.indexed ?? 0
  const failed = progress?.failed ?? 0
  return {
    ok: !progress?.error, error: progress?.error, connected,
    done: job?.done ?? true, indexed, failed,
    total: progress && !progress.page ? indexed + failed + progress.queue.length : null,
    updatedAt: job?.updated_at ?? null,
    retryAt: job && !job.done && Date.parse(job.available_at) > Date.now() ? job.available_at : null,
  }
}

export async function githubIndex(admin: SupabaseClient, scope: Scope, action: "read" | "start" | "continue") {
  const { ownerId, workspaceId } = scope
  const workspace = await admin.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle()
  if (workspace.error) throw workspace.error
  if (workspace.data?.owner_id !== ownerId) {
    return { ok: false, forbidden: true, error: "Workspace owner access required." }
  }
  const config = await resolveWorkspaceGithubRuntimeConfig(admin, { ...scope, isOwnerHint: false })
  const connection = config.source + "/" + config.githubLogin
  const table = () => admin.from("github_knowledge_sync")
  const scoped = () => table().select("*").eq("workspace_id", workspaceId).eq("owner_id", ownerId)
  const getJob = async () => {
    const { data, error } = await scoped().maybeSingle()
    if (error) throw error
    return data as Job | null
  }
  let job = await getJob()
  const matching = job?.connection === connection ? job : null
  if (action === "read") return status(!!config.token, matching)
  if (!config.token || (!matching && action !== "start")) {
    if (job && !job.done) {
      const { error } = await table().delete().eq("workspace_id", workspaceId).eq("updated_at", job.updated_at)
      if (error) throw error
    }
    return { ok: false, error: "Connect GitHub and start a new sync." }
  }
  if (action === "start" && !job) {
    const { error } = await table().upsert({
      workspace_id: workspaceId, owner_id: ownerId, connection, progress: initialProgress(),
    }, { onConflict: "workspace_id", ignoreDuplicates: true })
    if (error) throw error
    job = await getJob()
  }
  if (!job || (job.done && action !== "start")) return status(true, job)
  // Compare-and-swap the lease. A second tab or cron worker cannot advance
  // the same cursor. A crashed function leaves the queue available for retry.
  const now = new Date().toISOString()
  const lease = new Date(Date.now() + 150_000).toISOString()
  const restart = job.done || job.connection !== connection
  const { data, error } = await table().update({
    available_at: lease,
    ...(restart ? { connection, done: false, progress: initialProgress(), updated_at: now } : {}),
  }).eq("workspace_id", workspaceId).eq("owner_id", ownerId)
    .eq("updated_at", job.updated_at).lte("available_at", now).select("*").maybeSingle()
  if (error) throw error
  if (!data) return status(true, await getJob())

  const progress: Progress = data.progress
  const store = supabaseKnowledgeRepo(admin)
  const retry = await runBatch(config.token, progress, async spec => {
    const built = buildDocFields({
      ...spec, frontmatter: spec.frontmatter as unknown as Parameters<typeof buildDocFields>[0]["frontmatter"],
    })
    await store.putDoc({ ...built, workspace_id: workspaceId, owner_id: ownerId })
  })
  const result = await table().update({
    progress, done: !!progress.error || (!progress.page && !progress.queue.length),
    updated_at: new Date().toISOString(), available_at: new Date(retry).toISOString(),
  }).eq("workspace_id", workspaceId).eq("owner_id", ownerId).eq("available_at", lease).select("*").single()
  if (result.error) throw result.error
  return status(true, result.data)
}
