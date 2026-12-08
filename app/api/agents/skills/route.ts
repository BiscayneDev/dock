import { NextResponse } from "next/server"
import { readFile, readdir } from "fs/promises"
import { join } from "path"
import { existsSync } from "fs"
import { homedir } from "os"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient, agentTokenWorkspace } from "@/lib/tenancy"
import { agentTokenAuthorized } from "@/lib/agent-auth"
import {
  assignmentsFromSkills,
  deleteSkill,
  isMissingWorkspaceSkillsTableError,
  listSkills,
  readAssignmentsFile,
  supabaseConfigured,
  upsertSkill,
  writeAssignmentsFile,
} from "@/lib/workspace-skills-store"

const CATEGORY_MAP: Record<string, string> = {
  "last30days": "research", "summarize": "research", "scrapling": "research",
  "blogwatcher": "research", "xurl": "communication",
  "coding-agent": "engineering", "github": "engineering", "gh-issues": "engineering",
  "skill-creator": "engineering",
  "mooniq-check-wallet": "crypto", "mooniq-buy-crypto": "crypto",
  "mooniq-sell-crypto": "crypto", "mooniq-swap-tokens": "crypto",
  "mooniq-discover-tokens": "crypto", "mooniq-lending": "crypto",
  "mooniq-limit-orders": "crypto", "mooniq-recurring-orders": "crypto",
  "mooniq-onramp-offramp": "crypto", "mooniq-auth": "crypto",
  "gog": "communication", "imsg": "communication", "wacli": "communication",
  "discord": "communication", "slack": "communication",
  "weather": "productivity", "healthcheck": "productivity", "clawhub": "productivity",
  "model-usage": "productivity", "auto-updater": "productivity",
  "ontology": "productivity", "peekaboo": "productivity", "canvas": "productivity",
  "gemini": "ai", "sag": "ai", "openai-whisper": "ai", "openai-whisper-api": "ai",
  "openai-image-gen": "ai", "nano-banana-pro": "ai", "nano-pdf": "ai",
}

const DEFAULT_ASSIGNMENTS: Record<string, string[]> = {
  [CHIEF_RUNTIME_KEY]: [],
  scout: [],
  builder: [],
  baron: [],
  "deal-flow": [],
}

function getCategory(name: string): string {
  return CATEGORY_MAP[name] ?? "other"
}

async function parseFrontmatter(filePath: string): Promise<{ name: string; description: string } | null> {
  try {
    const content = await readFile(filePath, "utf-8")
    const match = content.match(/^---\n([\s\S]*?)\n---/)
    if (!match) return null
    const fm = match[1]
    const nameMatch = fm.match(/^name:\s*(.+)$/m)
    const descMatch = fm.match(/^description:\s*["']?(.+?)["']?$/m)
    if (!nameMatch) return null
    return {
      name: nameMatch[1].trim(),
      description: descMatch ? descMatch[1].trim().replace(/^['"]|['"]$/g, "") : "",
    }
  } catch { return null }
}

async function getDisabledSkills(): Promise<Set<string>> {
  try {
    const cfgPath = join(homedir(), ".openclaw", "openclaw.json")
    const cfg = JSON.parse(await readFile(cfgPath, "utf-8"))
    const entries = cfg?.skills?.entries ?? {}
    return new Set(Object.entries(entries).filter(([, v]: [string, unknown]) => (v as Record<string, unknown>)?.enabled === false).map(([k]) => k))
  } catch { return new Set() }
}

async function buildCatalog() {
  const disabled = await getDisabledSkills()
  const dirs = [
    join("/opt/homebrew/lib/node_modules/openclaw/skills"),
    join(homedir(), "clawd", "skills"),
  ]
  const skills: Array<{ name: string; description: string; category: string }> = []
  const seen = new Set<string>()

  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    const entries = await readdir(dir)
    for (const entry of entries) {
      const skillMd = join(dir, entry, "SKILL.md")
      if (!existsSync(skillMd)) continue
      const parsed = await parseFrontmatter(skillMd)
      if (!parsed || seen.has(parsed.name)) continue
      if (disabled.has(parsed.name)) continue
      seen.add(parsed.name)
      skills.push({ name: parsed.name, description: parsed.description, category: getCategory(parsed.name) })
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The workspace a skills call is scoped to: the signed-in user's workspace, or the
 * single-workspace binding for a valid DOCK_AGENT_TOKEN. Null means no scoped context.
 */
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
 * GET /api/agents/skills
 *
 * Assignments come from workspace_skills kind='assignment' (one row per agent, name = agent
 * runtime key). Local dev without Supabase reads data/agents-skills.json. The catalog still
 * describes what is installed on this host, so hosted instances get an empty catalog.
 */
export async function GET(req: Request) {
  const workspaceId = await resolveWorkspaceId(req)
  let assignments: Record<string, string[]>

  if (workspaceId && supabaseConfigured()) {
    try {
      const rows = await listSkills(adminClient(), workspaceId, "assignment")
      assignments = assignmentsFromSkills(rows)
    } catch (err) {
      if (!isMissingWorkspaceSkillsTableError(err as { message?: string })) {
        console.error("GET /api/agents/skills:", (err as Error).message)
      }
      assignments = {}
    }
  } else if (!supabaseConfigured()) {
    assignments = await readAssignmentsFile()
    if (Object.keys(assignments).length === 0) assignments = { ...DEFAULT_ASSIGNMENTS }
  } else {
    assignments = {}
  }

  const catalog = await buildCatalog()
  return NextResponse.json({ assignments, catalog })
}

/**
 * POST /api/agents/skills { assignments }
 *
 * Replace the workspace's assignment set: upsert every posted agent and delete assignment rows
 * for agents that disappeared. Request/response shape is unchanged from the JSON version.
 */
export async function POST(req: Request) {
  try {
    const { assignments } = await req.json() as { assignments: Record<string, string[]> }

    const workspaceId = await resolveWorkspaceId(req)
    if (workspaceId && supabaseConfigured()) {
      const admin = adminClient()
      const current = await listSkills(admin, workspaceId, "assignment")
      const postedKeys = new Set(Object.keys(assignments ?? {}))

      for (const [agent, skills] of Object.entries(assignments ?? {})) {
        await upsertSkill(admin, workspaceId, {
          name: agent,
          kind: "assignment",
          data: { skills: Array.isArray(skills) ? skills.filter((s) => typeof s === "string") : [] },
        })
      }
      for (const row of current) {
        if (!postedKeys.has(row.name)) await deleteSkill(admin, workspaceId, row.name, "assignment")
      }
      return NextResponse.json({ ok: true })
    }

    if (supabaseConfigured()) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 })
    }

    await writeAssignmentsFile(assignments)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 })
  }
}
