import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient, agentTokenWorkspace } from "@/lib/tenancy"
import { agentTokenAuthorized } from "@/lib/agent-auth"
import {
  deleteSkill,
  listSkills,
  readExternalSkillsFile,
  supabaseConfigured,
  upsertSkill,
  writeExternalSkillsFile,
} from "@/lib/workspace-skills-store"

type ExternalSkill = {
  name: string
  description: string
  category: string
  source_url?: string
  added_at: string
}

async function readExternalSkills(): Promise<ExternalSkill[]> {
  const rows = await readExternalSkillsFile()
  return rows as unknown as ExternalSkill[]
}

async function writeExternalSkills(skills: ExternalSkill[]): Promise<void> {
  await writeExternalSkillsFile(skills as unknown as Array<Record<string, unknown>>)
}

/** Signed-in workspace, or the agent-token workspace binding. Null = unscoped. */
async function resolveWorkspaceId(req: Request): Promise<string | null> {
  const ctx = await assistantContext()
  if (ctx) return ctx.workspaceId
  if (supabaseConfigured() && agentTokenAuthorized(req)) {
    const bound = await agentTokenWorkspace()
    if (bound !== "forbidden") return bound.workspaceId
  }
  return null
}

/**
 * POST /api/agents/skills/external
 * Manually add an external skill. Persisted as workspace_skills kind='external'; local dev
 * without Supabase keeps data/external-skills.json.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      name?: string
      description?: string
      category?: string
      source_url?: string
    }

    if (!body.name || !body.description) {
      return NextResponse.json(
        { ok: false, error: "name and description are required" },
        { status: 400 }
      )
    }

    const workspaceId = await resolveWorkspaceId(req)

    if (workspaceId && supabaseConfigured()) {
      const admin = adminClient()
      const existing = await listSkills(admin, workspaceId, "external")

      if (existing.some(s => s.name === body.name)) {
        return NextResponse.json(
          { ok: false, error: `Skill "${body.name}" already exists` },
          { status: 409 }
        )
      }

      const skill: ExternalSkill = {
        name: body.name,
        description: body.description,
        category: body.category ?? "other",
        source_url: body.source_url,
        added_at: new Date().toISOString(),
      }

      await upsertSkill(admin, workspaceId, {
        name: skill.name,
        kind: "external",
        data: skill as unknown as Record<string, unknown>,
      })

      return NextResponse.json({ ok: true, skill }, { status: 201 })
    }

    if (supabaseConfigured()) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 })
    }

    const existing = await readExternalSkills()

    if (existing.some(s => s.name === body.name)) {
      return NextResponse.json(
        { ok: false, error: `Skill "${body.name}" already exists` },
        { status: 409 }
      )
    }

    const skill: ExternalSkill = {
      name: body.name,
      description: body.description,
      category: body.category ?? "other",
      source_url: body.source_url,
      added_at: new Date().toISOString(),
    }

    await writeExternalSkills([...existing, skill])

    return NextResponse.json({ ok: true, skill }, { status: 201 })
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: String(err) },
      { status: 500 }
    )
  }
}

/**
 * DELETE /api/agents/skills/external { name }
 * Removes one imported skill from the caller's workspace.
 */
export async function DELETE(req: Request) {
  try {
    const { name } = await req.json() as { name?: string }

    if (!name) {
      return NextResponse.json(
        { ok: false, error: "name is required" },
        { status: 400 }
      )
    }

    const workspaceId = await resolveWorkspaceId(req)

    if (workspaceId && supabaseConfigured()) {
      const removed = await deleteSkill(adminClient(), workspaceId, name, "external")
      if (!removed) {
        return NextResponse.json(
          { ok: false, error: `Skill "${name}" not found` },
          { status: 404 }
        )
      }
      return NextResponse.json({ ok: true })
    }

    if (supabaseConfigured()) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 })
    }

    const existing = await readExternalSkills()
    const filtered = existing.filter(s => s.name !== name)

    if (filtered.length === existing.length) {
      return NextResponse.json(
        { ok: false, error: `Skill "${name}" not found` },
        { status: 404 }
      )
    }

    await writeExternalSkills(filtered)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: String(err) },
      { status: 500 }
    )
  }
}
