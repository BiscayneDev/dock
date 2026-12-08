import { BIN } from "@/lib/config"
import { NextResponse } from "next/server"
import { exec } from "child_process"
import { promisify } from "util"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  isMissingWorkspaceSkillsTableError,
  listSkills,
  supabaseConfigured,
  type WorkspaceSkill,
} from "@/lib/workspace-skills-store"

const execAsync = promisify(exec)

type UiSkill = {
  name: unknown
  description: unknown
  emoji: unknown
  source: unknown
  homepage: unknown
  status: unknown
}

/** Stored skill object -> the array shape the skills UI has always consumed. */
function toUiSkill(skill: Record<string, unknown>): UiSkill {
  return {
    name: skill.name,
    description: skill.description ?? "",
    emoji: skill.emoji ?? null,
    source: skill.source ?? "workspace",
    homepage: skill.homepage ?? skill.source_url ?? null,
    status: skill.status ?? "ready",
  }
}

/** Local dev only: the openclaw CLI catalog, used when Supabase is not configured. */
async function listFromCli(): Promise<UiSkill[]> {
  const { stdout } = await execAsync(`${BIN.openclaw} skills list --json`, {
    env: { ...process.env, PATH: `${BIN.openclaw.replace(/\/[^/]+$/, "")}:/usr/local/bin:/usr/bin:/bin` },
  })
  const data = JSON.parse(stdout)
  const raw: Array<Record<string, unknown>> = Array.isArray(data) ? data : (data.skills ?? [])

  return raw.map((s) => ({
    name: s.name,
    description: s.description,
    emoji: s.emoji,
    source: typeof s.source === "string"
      ? s.source.replace("openclaw-", "").replace("-personal", "").replace("-workspace", "workspace")
      : s.source,
    homepage: s.homepage,
    status: s.disabled ? "disabled" : s.eligible ? "ready" : "missing",
  }))
}

/**
 * GET /api/skills
 *
 * Imported SKILL.md entries (workspace_skills kind='external') for the caller's workspace.
 * Works on Vercel: no CLI dependency. Local dev without Supabase still falls back to the
 * openclaw CLI, then to data/external-skills.json.
 */
export async function GET() {
  const ctx = await assistantContext()

  if (ctx && supabaseConfigured()) {
    try {
      const rows = await listSkills(adminClient(), ctx.workspaceId, "external")
      return NextResponse.json(rows.map((row: WorkspaceSkill) => toUiSkill({ ...row.data, name: row.name })))
    } catch (err) {
      if (isMissingWorkspaceSkillsTableError(err as { message?: string })) {
        console.error("GET /api/skills: workspace_skills missing:", (err as Error).message)
        return NextResponse.json([])
      }
      console.error("Skills API error:", err)
      return NextResponse.json([])
    }
  }

  // No Supabase context. Hosted instances must not shell out; return an empty catalog.
  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    return NextResponse.json([])
  }

  try {
    const skills = await listFromCli()
    return NextResponse.json(skills)
  } catch (err) {
    console.error("Skills API error:", err)
    return NextResponse.json([], { status: 200 })
  }
}
