import { assistantContext } from "@/lib/assistant-store"
import { load } from "@/lib/artifact-store"
import { verifyGithubTokenAgainstApi } from "@/lib/github-connect"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"
import { resolveGithubPrBase, validateGithubPrProposal, validateRepoSlug } from "@/lib/github-proposals"
import { stageGithubProposalDecision } from "@/lib/github-proposals-server"
import {
  DEFAULT_LANDING_TARGET_PATH,
  artifactPushRunId,
  buildLandingArtifactPrFiles,
  buildLandingSyncBranchName,
  validateLandingTargetPath,
} from "@/lib/landing-sync"
import { adminClient } from "@/lib/tenancy"

export const dynamic = "force-dynamic"

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (req.headers.get("origin") !== new URL(req.url).origin) {
    return Response.json({ error: "Forbidden" }, { status: 403 })
  }
  if (
    !req.headers.get("content-type")?.includes("application/json") ||
    Number(req.headers.get("content-length")) > 16384
  ) {
    return Response.json({ error: "Invalid request" }, { status: 400 })
  }

  const ctx = await assistantContext()
  if (!ctx) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const rawBody: unknown = await req.json().catch(() => null)
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return Response.json({ error: "Invalid request" }, { status: 400 })
  }
  const body = rawBody as Record<string, unknown>

  if (!Number.isSafeInteger(body.version) || (body.version as number) <= 0) {
    return Response.json({ error: "version is required" }, { status: 400 })
  }

  const { id } = await params
  const doc = await load(ctx, id)
  if (!doc) {
    return Response.json({ error: "Not found" }, { status: 404 })
  }
  if (doc.artifact.version !== body.version) {
    return Response.json(
      { error: "Artifact has changed", latest: doc.artifact.version },
      { status: 409 },
    )
  }

  const admin = adminClient()
  const ghCfg = await resolveWorkspaceGithubRuntimeConfig(admin, {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.userId,
    isOwnerHint: Boolean(ctx.isOwner),
  })
  if (!ghCfg.token) {
    return Response.json(
      { error: "Connect GitHub in Settings -> Connections before staging a pull request." },
      { status: 400 },
    )
  }

  let repo: string
  if (doc.landingBinding) {
    if (
      body.landingRepo !== undefined &&
      body.landingRepo !== null &&
      String(body.landingRepo).trim() !== ""
    ) {
      const repoCheck = validateRepoSlug(body.landingRepo)
      if (!repoCheck.ok) {
        return Response.json({ error: repoCheck.error }, { status: 400 })
      }
      if (repoCheck.repo.toLowerCase() !== doc.landingBinding.landingRepo.toLowerCase()) {
        return Response.json(
          { error: `Artifact is bound to repository ${doc.landingBinding.landingRepo}` },
          { status: 400 },
        )
      }
    }
    repo = doc.landingBinding.landingRepo
  } else {
    const candidate = body.landingRepo ?? ghCfg.defaultRepo
    const repoCheck = validateRepoSlug(candidate)
    if (!repoCheck.ok) {
      return Response.json(
        { error: "Enter a target GitHub repository (owner/repo)." },
        { status: 400 },
      )
    }
    repo = repoCheck.repo
  }

  const pathCheck = validateLandingTargetPath(
    body.targetPath ?? doc.landingBinding?.targetPath ?? DEFAULT_LANDING_TARGET_PATH,
  )
  if (!pathCheck.ok) {
    return Response.json({ error: pathCheck.error }, { status: 400 })
  }
  const targetPath = pathCheck.path

  const verified = await verifyGithubTokenAgainstApi({
    token: ghCfg.token,
    defaultRepo: repo,
  })
  if (!verified.ok) {
    return Response.json({ error: verified.error }, { status: 400 })
  }
  if (verified.identity.repoPushAccess === false) {
    return Response.json(
      { error: `GitHub token lacks write access to ${repo}.` },
      { status: 403 },
    )
  }

  const files = buildLandingArtifactPrFiles({
    targetPath,
    html: doc.artifact.html,
    title: doc.artifact.title,
  })
  const branchName = buildLandingSyncBranchName(doc.artifact.version, doc.artifact.html)
  const prTitle =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 180)
      : `feat(landing): sync ${doc.artifact.title.slice(0, 120)} (v${doc.artifact.version})`
  const prBody = [
    `Syncs Dock Inbox landing page artifact **${doc.artifact.title}** (v${doc.artifact.version}) into \`${targetPath}\`.`,
    "",
    `- Artifact ID: \`${id}\``,
    `- Version: \`v${doc.artifact.version}\``,
    `- Target file: \`${targetPath}\``,
  ].join("\n")

  const base = await resolveGithubPrBase(repo, null, ghCfg.token).catch(() => null)
  if (!base) return Response.json({ error: "Could not verify the GitHub base. No proposal staged." }, { status: 502 })
  const prCheck = validateGithubPrProposal({
    kind: "pr",
    repo,
    title: prTitle,
    body: prBody,
    branchName,
    ...base,
    files,
  })
  if (!prCheck.ok) {
    return Response.json({ error: prCheck.error }, { status: 400 })
  }

  const runId = artifactPushRunId(id, doc.artifact.version)
  const { data: existingRun } = await admin
    .from("task_runs")
    .select("id, workspace_id")
    .eq("id", runId)
    .maybeSingle()

  if (existingRun && (existingRun as { workspace_id?: string }).workspace_id !== ctx.workspaceId) {
    return Response.json({ error: "Conflict" }, { status: 409 })
  }

  let insertedRun = false
  if (!existingRun) {
    const { error: insertError } = await admin.from("task_runs").insert({
      id: runId,
      workspace_id: ctx.workspaceId,
      owner_id: ctx.userId,
      project_id: doc.project,
      agent_key: "designer",
      target: "cloud",
      status: "succeeded",
      budget_cents: 1,
      spent_cents: 0,
      output: `Staged landing page artifact "${doc.artifact.title}" (v${doc.artifact.version}) -> ${repo}:${targetPath}`,
      payload: {
        mode: "build",
        kind: "artifact_push",
        artifactId: id,
        artifactVersion: doc.artifact.version,
      },
    })
    if (insertError) {
      if (insertError.code === "23505") {
        const { data: racedRun } = await admin
          .from("task_runs")
          .select("id, workspace_id")
          .eq("id", runId)
          .maybeSingle()
        if (!racedRun || (racedRun as { workspace_id?: string }).workspace_id !== ctx.workspaceId) {
          return Response.json({ error: "Conflict" }, { status: 409 })
        }
        insertedRun = false
      } else {
        return Response.json({ error: "Could not stage pull request" }, { status: 502 })
      }
    } else {
      insertedRun = true
    }
  }

  try {
    const staged = await stageGithubProposalDecision({
      admin,
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      runId,
      proposal: prCheck.value,
    })
    return Response.json({
      ok: true,
      decisionId: staged.decisionId,
      artifactRef: staged.artifactRef,
      artifactHash: staged.artifactHash,
      repo,
      targetPath,
      branchName,
      reused: staged.reused,
    })
  } catch {
    if (insertedRun) {
      await admin.from("task_runs").delete().eq("id", runId).eq("workspace_id", ctx.workspaceId)
    }
    return Response.json({ error: "Could not stage pull request" }, { status: 502 })
  }
}
