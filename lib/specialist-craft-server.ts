import type { SupabaseClient } from "@supabase/supabase-js"
import {
  buildSpecialistSystemBlock,
  deriveLessonFromDecisionVerdict,
  formatCraftLessonContent,
  normalizeCraftAgentKey,
  parseCraftLessonContent,
  type CraftLessonEntry,
} from "@/lib/specialist-craft"

interface RawMemoryRow {
  id: string
  content: string
  created_at: string
}

interface RawAgentRow {
  display_name: string
  role: string
  persona: string
  runtime_agent: string
  config: Record<string, unknown> | null
}

/** Lists active `[craft:<agentKey>]` feedback lessons for a single workspace (strictly tenant-scoped). */
export async function listSpecialistCraftLessons(
  client: SupabaseClient,
  scope: { workspaceId: string; agentKey?: string | null; limit?: number },
): Promise<CraftLessonEntry[]> {
  const cap = Math.max(1, Math.min(100, scope.limit ?? 50))
  const { data, error } = await client
    .from("memory_items")
    .select("id, content, created_at")
    .eq("workspace_id", scope.workspaceId)
    .like("content", "[craft:%")
    .order("created_at", { ascending: false })
    .limit(cap)

  if (error || !Array.isArray(data)) return []

  const filterKey = scope.agentKey ? normalizeCraftAgentKey(scope.agentKey) : null
  const out: CraftLessonEntry[] = []
  for (const raw of data as unknown as RawMemoryRow[]) {
    const parsed = parseCraftLessonContent(raw.content)
    if (!parsed) continue
    if (filterKey && parsed.agentKey !== filterKey && parsed.agentKey !== "team") continue
    out.push({
      id: String(raw.id),
      agentKey: parsed.agentKey,
      rule: parsed.rule,
      createdAt: String(raw.created_at),
    })
  }
  return out
}

/** Inserts a deduplicated `[craft:<agentKey>]` rule into `public.memory_items` for this workspace. */
export async function addSpecialistCraftLesson(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    ownerId: string
    agentKey?: string | null
    rule: string
  },
): Promise<{ ok: true; lesson: CraftLessonEntry } | { ok: false; error: string }> {
  const formatted = formatCraftLessonContent({
    agentKey: input.agentKey,
    rule: input.rule,
  })
  if (!formatted) {
    return { ok: false, error: "Feedback rule must be at least 6 characters." }
  }
  const parsed = parseCraftLessonContent(formatted)
  if (!parsed) {
    return { ok: false, error: "Invalid craft rule." }
  }

  const existing = await listSpecialistCraftLessons(admin, {
    workspaceId: input.workspaceId,
    limit: 60,
  })
  const duplicate = existing.find(
    (item) =>
      item.agentKey === parsed.agentKey &&
      item.rule.trim().toLowerCase() === parsed.rule.trim().toLowerCase(),
  )
  if (duplicate) {
    return { ok: true, lesson: duplicate }
  }

  const { data, error } = await admin
    .from("memory_items")
    .insert({
      owner_id: input.ownerId,
      workspace_id: input.workspaceId,
      project_id: null,
      scope: "fact",
      type: "preference",
      content: formatted,
      conversation_id: null,
    })
    .select("id, content, created_at")
    .single()

  if (error || !data) {
    return { ok: false, error: error?.message ?? "Could not save craft lesson." }
  }

  const row = data as unknown as RawMemoryRow
  return {
    ok: true,
    lesson: {
      id: String(row.id),
      agentKey: parsed.agentKey,
      rule: parsed.rule,
      createdAt: String(row.created_at),
    },
  }
}

export async function deleteSpecialistCraftLesson(
  admin: SupabaseClient,
  input: { workspaceId: string; id: string },
): Promise<boolean> {
  const { data, error } = await admin
    .from("memory_items")
    .delete()
    .eq("id", input.id)
    .eq("workspace_id", input.workspaceId)
    .like("content", "[craft:%")
    .select("id")

  if (error) return false
  return Array.isArray(data) && data.length > 0
}

/**
 * Loads the specialist's configured DB persona + elite archetype charter + workspace
 * craft feedback lessons for injection into `lib/worker.ts`. Never throws.
 */
export async function loadSpecialistPromptInjection(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    agentKey: string
    isChief: boolean
  },
): Promise<string | null> {
  try {
    const [agentRes, lessons, kbDocsRes] = await Promise.all([
      admin
        .from("agents")
        .select("display_name, role, persona, runtime_agent, config")
        .eq("workspace_id", input.workspaceId)
        .eq("runtime_agent", input.agentKey)
        .maybeSingle(),
      listSpecialistCraftLessons(admin, {
        workspaceId: input.workspaceId,
        agentKey: input.agentKey,
        limit: 40,
      }),
      admin
        .from("knowledge_documents")
        .select("doc_id, title, description, trust_tier")
        .eq("workspace_id", input.workspaceId)
        .eq("status", "active")
        .order("updated_at", { ascending: false })
        .limit(5),
    ])

    const row = (agentRes.data ?? null) as unknown as RawAgentRow | null
    const cfg =
      row?.config && typeof row.config === "object" && !Array.isArray(row.config)
        ? row.config
        : {}
    const tags = Array.isArray(cfg.tags)
      ? cfg.tags.filter((t): t is string => typeof t === "string")
      : []

    const baseBlock = buildSpecialistSystemBlock({
      displayName: row?.display_name ?? input.agentKey,
      runtimeAgent: row?.runtime_agent ?? input.agentKey,
      role: row?.role ?? null,
      persona: row?.persona ?? null,
      tags,
      isChief: input.isChief,
      lessons,
    })

    const kbDocs = Array.isArray(kbDocsRes.data)
      ? (kbDocsRes.data as Array<Record<string, unknown>>)
      : []
    if (kbDocs.length === 0) return baseBlock

    const kbLines = kbDocs.map((d) => {
      const title = String(d.title ?? d.doc_id ?? "").trim()
      const desc = String(d.description ?? "").trim().slice(0, 140)
      return desc ? `- ${title}: ${desc}` : `- ${title}`
    })
    return `${baseBlock}\n\nWORKSPACE CANONICAL KNOWLEDGE INDEX (query full text via memory tool):\n${kbLines.join("\n")}`
  } catch {
    return null
  }
}

/**
 * Captures founder feedback from `PATCH /api/decisions/:id` verdicts and attributes it to
 * the specialist (`task_runs.agent_key`) that produced the proposal. Never throws.
 */
export async function recordDecisionFeedbackLesson(
  admin: SupabaseClient,
  input: {
    workspaceId: string
    ownerId: string
    decisionTitle?: string | null
    decisionKind?: string | null
    requestedByRun?: string | null
    status: string
    reason?: string | null
    note?: string | null
  },
): Promise<void> {
  try {
    let agentKey = "team"
    if (input.requestedByRun) {
      const { data } = await admin
        .from("task_runs")
        .select("agent_key")
        .eq("id", input.requestedByRun)
        .eq("workspace_id", input.workspaceId)
        .maybeSingle()
      const rawKey = (data as { agent_key?: unknown } | null)?.agent_key
      if (typeof rawKey === "string" && rawKey.trim()) {
        agentKey = rawKey.trim()
      }
    }

    const derived = deriveLessonFromDecisionVerdict({
      decisionTitle: input.decisionTitle,
      decisionKind: input.decisionKind,
      status: input.status,
      reason: input.reason,
      note: input.note,
      agentKey,
    })
    if (!derived) return

    await addSpecialistCraftLesson(admin, {
      workspaceId: input.workspaceId,
      ownerId: input.ownerId,
      agentKey: derived.agentKey,
      rule: derived.rule,
    })
  } catch {
    // Feedback capture must never block decision execution
  }
}
