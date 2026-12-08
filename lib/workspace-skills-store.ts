/**
 * Workspace skills persistence (migration 0028).
 *
 * Skills were split across two JSON files (data/external-skills.json for imported SKILL.md
 * entries, data/agents-skills.json for per-agent assignments) and only existed on whichever
 * instance wrote them. This store puts both in public.workspace_skills, keyed by
 * (workspace_id, name, kind), so hosted/Vercel deployments can read and write them.
 *
 * The whole skill object (or, for an assignment, { skills: string[] }) lives in `data` jsonb.
 * Callers pass the caller's workspace id explicitly; nothing here falls back to "the first
 * workspace". The JSON files remain readable for local dev, and are only ever written when
 * Supabase is not configured.
 *
 * The pure helpers are import-free at runtime (type-only imports are erased), so they can be
 * unit-tested under `node --test` without resolving path aliases.
 */

import { mkdir, readFile, writeFile } from "fs/promises"
import { dirname, join } from "path"
import type { SupabaseClient } from "@supabase/supabase-js"

export const WORKSPACE_SKILLS_TABLE = "workspace_skills"

export type SkillKind = "external" | "assignment"

export interface WorkspaceSkill {
  name: string
  kind: SkillKind
  data: Record<string, unknown>
  updatedAt?: string
}

export interface WorkspaceSkillInput {
  name: string
  kind: SkillKind
  data: Record<string, unknown>
}

/** One imported SKILL.md entry persisted with kind='external'. */
export interface ExternalSkillInput {
  name: string
  data: Record<string, unknown>
}

const EXTERNAL_SKILLS_PATH = join(process.cwd(), "data", "external-skills.json")
const ASSIGNMENTS_PATH = join(process.cwd(), "data", "agents-skills.json")

const SELECT = "name, kind, data, updated_at"
const MAX_NAME_LENGTH = 120

/** True when the app has a Supabase URL + service-role key, i.e. the DB path is available. */
export function supabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
}

/** True when the error means migration 0028 has not been applied yet. */
export function isMissingWorkspaceSkillsTableError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false
  if (error.code === "42P01" || error.code === "PGRST205") return true
  return /workspace_skills/i.test(error.message ?? "") && /does not exist|not find/i.test(error.message ?? "")
}

export function isSkillKind(value: unknown): value is SkillKind {
  return value === "external" || value === "assignment"
}

/** Pure: a valid row name is 1..120 characters (mirrors the table CHECK). */
export function isValidSkillName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_NAME_LENGTH
}

/** Pure: the insert/update payload for one skill row. Throws on an invalid name/kind/data. */
export function skillRowValues(
  workspaceId: string,
  input: WorkspaceSkillInput,
): { workspace_id: string; name: string; kind: SkillKind; data: Record<string, unknown>; updated_at: string } {
  if (!workspaceId) throw new Error("workspace skills store: workspaceId is required")
  if (!isValidSkillName(input.name)) {
    throw new Error(`workspace skills store: invalid skill name (1-${MAX_NAME_LENGTH} chars required)`)
  }
  if (!isSkillKind(input.kind)) throw new Error("workspace skills store: invalid skill kind")
  if (!input.data || typeof input.data !== "object" || Array.isArray(input.data)) {
    throw new Error("workspace skills store: data must be an object")
  }
  return {
    workspace_id: workspaceId,
    name: input.name,
    kind: input.kind,
    data: input.data,
    updated_at: new Date().toISOString(),
  }
}

/** Pure: the WorkspaceSkill carried by a row, or null when the row is malformed. */
export function skillFromRow(row: Record<string, unknown> | null | undefined): WorkspaceSkill | null {
  if (!row) return null
  const name = row.name
  const kind = row.kind
  const data = row.data
  if (!isValidSkillName(name) || !isSkillKind(kind)) return null
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const updatedAt = typeof row.updated_at === "string" ? row.updated_at : undefined
  return { name, kind, data: data as Record<string, unknown>, updatedAt }
}

/** Pure: rows -> skills, dropping malformed rows while preserving order. */
export function skillsFromRows(rows: Array<Record<string, unknown>> | null | undefined): WorkspaceSkill[] {
  const out: WorkspaceSkill[] = []
  for (const row of rows ?? []) {
    const skill = skillFromRow(row)
    if (skill) out.push(skill)
  }
  return out
}

/** Pure: kind='assignment' rows -> the agents-skills.json shape (agent key -> skill names). */
export function assignmentsFromSkills(skills: WorkspaceSkill[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const skill of skills) {
    if (skill.kind !== "assignment") continue
    const raw = skill.data.skills
    out[skill.name] = Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : []
  }
  return out
}

/** Pure: kind='external' rows -> stored skill objects (name included), dropping bad rows. */
export function externalSkillsFromSkills(skills: WorkspaceSkill[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const skill of skills) {
    if (skill.kind !== "external") continue
    out.push({ ...skill.data, name: skill.name })
  }
  return out
}

/** All of a workspace's skills of one kind, ordered by name. */
export async function listSkills(
  admin: SupabaseClient,
  workspaceId: string,
  kind: SkillKind,
): Promise<WorkspaceSkill[]> {
  if (!workspaceId) throw new Error("workspace skills store: workspaceId is required")
  if (!isSkillKind(kind)) throw new Error("workspace skills store: invalid skill kind")
  const { data, error } = await admin
    .from(WORKSPACE_SKILLS_TABLE)
    .select(SELECT)
    .eq("workspace_id", workspaceId)
    .eq("kind", kind)
    .order("name", { ascending: true })
  if (error) throw new Error(`workspace_skills: ${error.message}`)
  return skillsFromRows(data as Array<Record<string, unknown>> | null)
}

/** Insert or update one skill. Returns the stored shape. */
export async function upsertSkill(
  admin: SupabaseClient,
  workspaceId: string,
  input: WorkspaceSkillInput,
): Promise<WorkspaceSkill> {
  const values = skillRowValues(workspaceId, input)
  const { error } = await admin
    .from(WORKSPACE_SKILLS_TABLE)
    .upsert(values, { onConflict: "workspace_id,name,kind" })
  if (error) throw new Error(`workspace_skills: ${error.message}`)
  return { name: values.name, kind: values.kind, data: values.data, updatedAt: values.updated_at }
}

/** Delete one skill scoped to (workspaceId, name, kind). False when nothing matched. */
export async function deleteSkill(
  admin: SupabaseClient,
  workspaceId: string,
  name: string,
  kind: SkillKind,
): Promise<boolean> {
  if (!workspaceId || !isValidSkillName(name) || !isSkillKind(kind)) return false
  const { data, error } = await admin
    .from(WORKSPACE_SKILLS_TABLE)
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("name", name)
    .eq("kind", kind)
    .select("name")
  if (error) throw new Error(`workspace_skills: ${error.message}`)
  return (data ?? []).length > 0
}

/**
 * Upsert many imported skills in one statement (kind='external'). Later entries win on a
 * duplicate name, matching the JSON importer's by-name merge.
 */
export async function importExternalSkills(
  admin: SupabaseClient,
  workspaceId: string,
  entries: ExternalSkillInput[],
): Promise<number> {
  if (!workspaceId) throw new Error("workspace skills store: workspaceId is required")
  const byName = new Map<string, Record<string, unknown>>()
  for (const entry of entries) {
    if (!isValidSkillName(entry.name)) continue
    if (!entry.data || typeof entry.data !== "object" || Array.isArray(entry.data)) continue
    byName.set(entry.name, entry.data)
  }
  if (byName.size === 0) return 0
  const rows = [...byName.entries()].map(([name, data]) =>
    skillRowValues(workspaceId, { name, kind: "external", data }),
  )
  const { error } = await admin
    .from(WORKSPACE_SKILLS_TABLE)
    .upsert(rows, { onConflict: "workspace_id,name,kind" })
  if (error) throw new Error(`workspace_skills: ${error.message}`)
  return rows.length
}

// ---------------------------------------------------------------------------
// Local dev fallback: the pre-0028 JSON files. Reads always work; writes refuse
// once Supabase is configured so the two stores cannot drift.
// ---------------------------------------------------------------------------

/** Read data/external-skills.json. Missing/malformed files read as an empty list. */
export async function readExternalSkillsFile(): Promise<Array<Record<string, unknown>>> {
  try {
    const raw = JSON.parse(await readFile(EXTERNAL_SKILLS_PATH, "utf-8"))
    if (!Array.isArray(raw)) return []
    return raw.filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object" && !Array.isArray(s))
  } catch {
    return []
  }
}

/** Write data/external-skills.json. Throws when Supabase is configured (DB is authoritative). */
export async function writeExternalSkillsFile(skills: Array<Record<string, unknown>>): Promise<void> {
  if (supabaseConfigured()) {
    throw new Error("workspace skills store: refusing to write JSON while Supabase is configured")
  }
  await mkdir(dirname(EXTERNAL_SKILLS_PATH), { recursive: true })
  await writeFile(EXTERNAL_SKILLS_PATH, JSON.stringify(skills, null, 2), "utf-8")
}

/** Read data/agents-skills.json (agent key -> skill names). Missing/malformed reads as {}. */
export async function readAssignmentsFile(): Promise<Record<string, string[]>> {
  try {
    const raw = JSON.parse(await readFile(ASSIGNMENTS_PATH, "utf-8"))
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
    const out: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!isValidSkillName(key)) continue
      out[key] = Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : []
    }
    return out
  } catch {
    return {}
  }
}

/** Write data/agents-skills.json. Throws when Supabase is configured (DB is authoritative). */
export async function writeAssignmentsFile(assignments: Record<string, string[]>): Promise<void> {
  if (supabaseConfigured()) {
    throw new Error("workspace skills store: refusing to write JSON while Supabase is configured")
  }
  await mkdir(dirname(ASSIGNMENTS_PATH), { recursive: true })
  await writeFile(ASSIGNMENTS_PATH, JSON.stringify(assignments, null, 2), "utf-8")
}
