import { NextResponse } from "next/server"
import { readFile, readdir } from "fs/promises"
import { join, resolve, isAbsolute, relative } from "path"
import { existsSync } from "fs"
import { parseSkillMd, findSkillMdPaths } from "@/lib/skills-skillmd"
import { currentUser, sessionClient, adminClient, agentTokenWorkspace } from "@/lib/tenancy"
import { agentTokenAuthorized } from "@/lib/agent-auth"
import { assistantContext } from "@/lib/assistant-store"
import {
  importExternalSkills,
  listSkills,
  readExternalSkillsFile,
  supabaseConfigured,
  writeExternalSkillsFile,
} from "@/lib/workspace-skills-store"

// POST /api/skills/import { dir?: string }
// Reads SKILL.md files from a skills directory (default: <cwd>/skills),
// parses each with parseSkillMd, and upserts the entries as workspace_skills
// kind='external' (data/external-skills.json is the local-only fallback).
// Auth: browser session or DOCK_AGENT_TOKEN (same gate as sibling agent routes).
// The `dir` param is confined to paths inside process.cwd(); traversal is
// rejected with 400 and the resolved absolute path is never echoed back.
const MAX_FILES = 200

type ExternalSkill = {
  name: string
  description: string
  category: string
  tags: string[]
  source_url?: string
  added_at: string
  source?: string
}

export async function POST(req: Request) {
  // Gate: signed-in browser session or valid agent token.
  let authed = agentTokenAuthorized(req)
  if (!authed) {
    try {
      const supabase = await sessionClient()
      authed = Boolean(await currentUser(supabase))
    } catch {
      authed = false
    }
  }
  if (!authed) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 })
  }

  let dirInput: string
  try {
    const body = (await req.json().catch(() => ({}))) as { dir?: string }
    dirInput = body.dir && body.dir.trim() ? body.dir.trim() : "skills"
  } catch {
    return NextResponse.json({ ok: false, error: "invalid request body" }, { status: 400 })
  }

  // Path confinement: the dir must resolve INSIDE process.cwd().
  const cwd = process.cwd()
  const dir = resolve(cwd, dirInput)
  const relToCwd = relative(cwd, dir)
  const inside = relToCwd !== "" && !relToCwd.startsWith("..") && !isAbsolute(relToCwd)
  if (!inside) {
    return NextResponse.json(
      { ok: false, error: `directory must be inside the project: ${dirInput}` },
      { status: 400 }
    )
  }

  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return NextResponse.json(
      { ok: false, error: `directory not readable: ${dirInput}` },
      { status: 400 }
    )
  }

  const candidates = findSkillMdPaths(entries).filter((rel) => existsSync(join(dir, rel)))
  const truncated = candidates.length > MAX_FILES
  const limited = candidates.slice(0, MAX_FILES)

  const errors: Array<{ path: string; message: string }> = []
  if (truncated) {
    errors.push({
      path: dirInput,
      message: `skipped ${candidates.length - MAX_FILES} files: only the first ${MAX_FILES} are imported`,
    })
  }

  const imported: ExternalSkill[] = []
  for (const rel of limited) {
    const path = join(dir, rel)
    try {
      const text = await readFile(path, "utf-8")
      const parsed = parseSkillMd(text, rel)
      imported.push({
        name: parsed.name,
        description: parsed.description,
        category: "other",
        tags: parsed.tags,
        added_at: new Date().toISOString(),
        source: "skillmd",
      })
    } catch (err) {
      errors.push({ path: rel, message: err instanceof Error ? err.message : String(err) })
    }
  }

  // Upsert by name. On re-import of a known name, preserve fields the importer
  // doesn't produce (category, source_url) — merge, don't overwrite.
  const ctx = await assistantContext()
  let workspaceId = ctx?.workspaceId ?? null
  if (!workspaceId && supabaseConfigured() && agentTokenAuthorized(req)) {
    const bound = await agentTokenWorkspace()
    if (bound !== "forbidden") workspaceId = bound.workspaceId
  }

  if (workspaceId && supabaseConfigured()) {
    try {
      const admin = adminClient()
      const existing = await listSkills(admin, workspaceId, "external")
      const byName = new Map(existing.map((s) => [s.name, s.data]))
      for (const skill of imported) {
        const prev = byName.get(skill.name)
        byName.set(skill.name, {
          ...skill,
          ...(prev ? { category: prev.category, ...(prev.source_url ? { source_url: prev.source_url } : {}) } : {}),
        })
      }
      await importExternalSkills(
        admin,
        workspaceId,
        [...byName.entries()].map(([name, data]) => ({ name, data })),
      )
      return NextResponse.json({
        ok: true,
        imported: imported.length,
        total: byName.size,
        errors,
      })
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        { status: 500 },
      )
    }
  }

  // Local-only fallback: the pre-0028 JSON file.
  const existing = await readExternalSkillsFile()
  const byName = new Map(existing.map((s) => [String(s.name), s]))
  for (const skill of imported) {
    const prev = byName.get(skill.name)
    byName.set(skill.name, {
      ...skill,
      ...(prev ? { category: prev.category, ...(prev.source_url ? { source_url: prev.source_url } : {}) } : {}),
    })
  }
  await writeExternalSkillsFile([...byName.values()])

  return NextResponse.json({
    ok: true,
    imported: imported.length,
    total: byName.size,
    errors,
  })
}
