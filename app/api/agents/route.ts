import { NextResponse } from "next/server"
import { readFile, writeFile } from "fs/promises"
import { join } from "path"
import type { SupabaseClient } from "@supabase/supabase-js"
import { currentUser, ensureWorkspace, sessionClient } from "@/lib/tenancy"
import {
  DEFAULT_SWARM_SPECIALISTS,
  deriveMonogram,
  mapAgentRowToData,
  missingSpecialistsToSeed,
  slugifyRuntimeKey,
  validateSubagentInput,
  type AgentData,
  type AgentRowInput,
  type SeedSubagentRow,
} from "@/lib/swarm-roster"

export type { AgentData }
export const dynamic = "force-dynamic"

const DATA_PATH = join(process.cwd(), "data", "agents.json")

interface StoredAgentRow extends AgentRowInput {
  created_at?: string
}

function hasSupabaseConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  )
}

function sortRosterRows<T extends { kind: string }>(rows: ReadonlyArray<T>): T[] {
  const chiefs = rows.filter((r) => r.kind === "chief_of_staff")
  const subagents = rows.filter((r) => r.kind !== "chief_of_staff")
  return [...chiefs, ...subagents]
}

async function fetchWorkspaceAgentRows(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<{ rows: StoredAgentRow[]; error: string | null }> {
  const { data, error } = await supabase
    .from("agents")
    .select(
      "id, kind, display_name, role, persona, runtime_agent, config, created_at",
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: true })

  if (error) {
    return { rows: [], error: error.message }
  }
  return { rows: (data ?? []) as StoredAgentRow[], error: null }
}

async function insertSeedRowsSafely(
  supabase: SupabaseClient,
  workspaceId: string,
  toSeed: ReadonlyArray<SeedSubagentRow>,
): Promise<string | null> {
  if (toSeed.length === 0) return null

  const payload = toSeed.map((s) => ({
    workspace_id: workspaceId,
    kind: s.kind,
    display_name: s.display_name,
    role: s.role,
    persona: s.persona,
    runtime_agent: s.runtime_agent,
    config: s.config,
  }))

  const { error } = await supabase.from("agents").insert(payload)
  if (!error) return null

  // On unique_violation race (23505), insert individually and ignore duplicates.
  if (error.code === "23505") {
    for (const row of payload) {
      const { error: singleErr } = await supabase.from("agents").insert(row)
      if (singleErr && singleErr.code !== "23505") {
        return singleErr.message
      }
    }
    return null
  }

  return error.message
}

async function requireAuthedWorkspace(): Promise<
  | { ok: true; supabase: SupabaseClient; workspaceId: string; userId: string }
  | { ok: false; response: NextResponse }
> {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not signed in" }, { status: 401 }),
    }
  }
  const ws = await ensureWorkspace(supabase, user)
  return { ok: true, supabase, workspaceId: ws.id, userId: user.id }
}

// ── File fallback helpers (used ONLY when Supabase env vars are absent) ──────

async function readAgentsFromFile(): Promise<AgentData[]> {
  try {
    const raw = await readFile(DATA_PATH, "utf-8")
    return JSON.parse(raw) as AgentData[]
  } catch {
    return []
  }
}

async function writeAgentsToFile(agents: AgentData[]): Promise<void> {
  await writeFile(DATA_PATH, JSON.stringify(agents, null, 2), "utf-8")
}

async function readFallbackAgents(): Promise<AgentData[]> {
  if (process.env.KV_REST_API_URL) {
    try {
      const { kv } = await import("@vercel/kv")
      const agents = await kv.get<AgentData[]>("agents")
      if (agents && agents.length > 0) return agents
    } catch {
      // Fall through to file
    }
  }
  return readAgentsFromFile()
}

async function writeFallbackAgents(agents: AgentData[]): Promise<void> {
  if (process.env.KV_REST_API_URL) {
    try {
      const { kv } = await import("@vercel/kv")
      await kv.set("agents", agents)
      return
    } catch {
      // Fall through to file
    }
  }
  await writeAgentsToFile(agents)
}

function normalizeFallbackAgent(agent: AgentData): AgentData {
  const runtimeKey = agent.runtimeAgent ?? agent.id
  return {
    ...agent,
    runtimeAgent: runtimeKey,
    monogram:
      agent.monogram ??
      deriveMonogram({
        kind: agent.isChief ? "chief_of_staff" : "subagent",
        display_name: agent.name,
        runtime_agent: runtimeKey,
      }),
  }
}

// ── Route handlers ───────────────────────────────────────────────────────────

export async function GET() {
  if (!hasSupabaseConfig()) {
    const agents = await readFallbackAgents()
    return NextResponse.json(agents.map(normalizeFallbackAgent))
  }

  try {
    const auth = await requireAuthedWorkspace()
    if (!auth.ok) return auth.response

    const initial = await fetchWorkspaceAgentRows(auth.supabase, auth.workspaceId)
    if (initial.error) {
      return NextResponse.json({ error: initial.error }, { status: 500 })
    }

    let rows = initial.rows
    const toSeed = missingSpecialistsToSeed(rows, false)
    if (toSeed.length > 0) {
      const seedErr = await insertSeedRowsSafely(
        auth.supabase,
        auth.workspaceId,
        toSeed,
      )
      if (seedErr) {
        return NextResponse.json({ error: seedErr }, { status: 500 })
      }
      const reread = await fetchWorkspaceAgentRows(auth.supabase, auth.workspaceId)
      if (reread.error) {
        return NextResponse.json({ error: reread.error }, { status: 500 })
      }
      rows = reread.rows
    }

    const ordered = sortRosterRows(rows).map(mapAgentRowToData)
    return NextResponse.json(ordered)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load agents"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 })
  }

  if (!hasSupabaseConfig()) {
    const agents = await readFallbackAgents()
    if (body?.action === "seed-defaults") {
      const existingRows = agents.map((a) => ({
        kind: a.isChief ? "chief_of_staff" : "subagent",
        display_name: a.name,
        runtime_agent: a.runtimeAgent ?? a.id,
      }))
      const missing = missingSpecialistsToSeed(existingRows, true)
      const seededAgents: AgentData[] = missing.map((s) => ({
        id: s.runtime_agent,
        runtimeAgent: s.runtime_agent,
        name: s.display_name,
        monogram: s.config.monogram,
        emoji: "",
        role: s.role,
        accent: "#ededef",
        description: s.persona,
        tags: s.config.tags,
        isChief: false,
        budget: s.config.budget,
      }))
      const updated = [...agents, ...seededAgents].map(normalizeFallbackAgent)
      await writeFallbackAgents(updated)
      return NextResponse.json(updated)
    }

    const validated = validateSubagentInput(body)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }
    const duplicate = agents.some(
      (a) => a.name.toLowerCase() === validated.value.displayName.toLowerCase(),
    )
    if (duplicate) {
      return NextResponse.json(
        { error: "An agent with that name already exists." },
        { status: 409 },
      )
    }
    const takenKeys = new Set(agents.map((a) => a.runtimeAgent ?? a.id))
    const runtimeKey = slugifyRuntimeKey(validated.value.displayName, takenKeys)
    const newAgent: AgentData = {
      id: runtimeKey,
      runtimeAgent: runtimeKey,
      name: validated.value.displayName,
      monogram: deriveMonogram({
        kind: "subagent",
        display_name: validated.value.displayName,
        runtime_agent: runtimeKey,
      }),
      emoji: "",
      role: validated.value.role,
      accent: "#ededef",
      description: validated.value.persona,
      tags: validated.value.tags,
      isChief: false,
      budget: validated.value.budget,
    }
    await writeFallbackAgents([...agents, newAgent])
    return NextResponse.json(newAgent, { status: 201 })
  }

  try {
    const auth = await requireAuthedWorkspace()
    if (!auth.ok) return auth.response

    const current = await fetchWorkspaceAgentRows(auth.supabase, auth.workspaceId)
    if (current.error) {
      return NextResponse.json({ error: current.error }, { status: 500 })
    }

    if (body?.action === "seed-defaults") {
      const toSeed = missingSpecialistsToSeed(current.rows, true)
      if (toSeed.length > 0) {
        const seedErr = await insertSeedRowsSafely(
          auth.supabase,
          auth.workspaceId,
          toSeed,
        )
        if (seedErr) {
          return NextResponse.json({ error: seedErr }, { status: 500 })
        }
      }
      const refreshed = await fetchWorkspaceAgentRows(
        auth.supabase,
        auth.workspaceId,
      )
      if (refreshed.error) {
        return NextResponse.json({ error: refreshed.error }, { status: 500 })
      }
      return NextResponse.json(
        sortRosterRows(refreshed.rows).map(mapAgentRowToData),
      )
    }

    const validated = validateSubagentInput(body)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }

    const nameTaken = current.rows.some(
      (r) =>
        r.display_name.trim().toLowerCase() ===
        validated.value.displayName.toLowerCase(),
    )
    if (nameTaken) {
      return NextResponse.json(
        { error: "An agent with that name already exists in your workspace." },
        { status: 409 },
      )
    }

    const takenKeys = new Set(current.rows.map((r) => r.runtime_agent))
    const runtimeAgent = slugifyRuntimeKey(
      validated.value.displayName,
      takenKeys,
    )
    const monogram = deriveMonogram({
      kind: "subagent",
      display_name: validated.value.displayName,
      runtime_agent: runtimeAgent,
    })

    const config: Record<string, unknown> = {
      tags: validated.value.tags,
      monogram,
      createdBy: auth.userId,
    }
    if (validated.value.budget !== undefined) {
      config.budget = validated.value.budget
    }

    const { data: inserted, error: insertError } = await auth.supabase
      .from("agents")
      .insert({
        workspace_id: auth.workspaceId,
        kind: "subagent",
        display_name: validated.value.displayName,
        role: validated.value.role,
        persona: validated.value.persona,
        runtime_agent: runtimeAgent,
        config,
      })
      .select("id, kind, display_name, role, persona, runtime_agent, config")
      .single()

    if (insertError) {
      if (insertError.code === "23505") {
        return NextResponse.json(
          { error: "An agent with that name already exists in your workspace." },
          { status: 409 },
        )
      }
      return NextResponse.json({ error: insertError.message }, { status: 400 })
    }

    return NextResponse.json(
      mapAgentRowToData(inserted as StoredAgentRow),
      { status: 201 },
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create agent"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 })
  }

  const queryId = new URL(request.url).searchParams.get("id")?.trim() || undefined
  const bodyDbId =
    typeof body.dbId === "string" && body.dbId.trim() ? body.dbId.trim() : undefined
  const bodyId =
    typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined
  const lookupId = bodyDbId ?? queryId ?? bodyId

  if (!lookupId) {
    return NextResponse.json({ error: "Missing agent id" }, { status: 400 })
  }

  if (!hasSupabaseConfig()) {
    const agents = await readFallbackAgents()
    const index = agents.findIndex(
      (a) =>
        a.dbId === lookupId ||
        a.id === lookupId ||
        a.runtimeAgent === lookupId,
    )
    if (index === -1) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 })
    }
    const existing = agents[index]
    const mergedInput = {
      name: body.name !== undefined ? body.name : existing.name,
      role: body.role !== undefined ? body.role : existing.role,
      description:
        body.description !== undefined
          ? body.description
          : body.persona !== undefined
            ? body.persona
            : existing.description,
      budget: body.budget !== undefined ? body.budget : existing.budget,
      tags: body.tags !== undefined ? body.tags : existing.tags,
    }
    const validated = validateSubagentInput(mergedInput)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }
    const duplicate = agents.some(
      (a, idx) =>
        idx !== index &&
        a.name.toLowerCase() === validated.value.displayName.toLowerCase(),
    )
    if (duplicate) {
      return NextResponse.json(
        { error: "An agent with that name already exists." },
        { status: 409 },
      )
    }
    const updatedAgent: AgentData = normalizeFallbackAgent({
      ...existing,
      name: validated.value.displayName,
      role: validated.value.role,
      description: validated.value.persona,
      budget: validated.value.budget,
      tags: validated.value.tags,
      isChief: existing.isChief,
    })
    const nextAgents = agents.map((a, idx) => (idx === index ? updatedAgent : a))
    await writeFallbackAgents(nextAgents)
    return NextResponse.json(updatedAgent)
  }

  try {
    const auth = await requireAuthedWorkspace()
    if (!auth.ok) return auth.response

    const current = await fetchWorkspaceAgentRows(auth.supabase, auth.workspaceId)
    if (current.error) {
      return NextResponse.json({ error: current.error }, { status: 500 })
    }

    const target =
      (bodyDbId ? current.rows.find((r) => r.id === bodyDbId) : undefined) ??
      current.rows.find(
        (r) => r.id === lookupId || r.runtime_agent === lookupId,
      )

    if (!target) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 })
    }

    const existingCfg =
      target.config &&
      typeof target.config === "object" &&
      !Array.isArray(target.config)
        ? { ...target.config }
        : {}

    const mergedInput = {
      name: body.name !== undefined ? body.name : target.display_name,
      role: body.role !== undefined ? body.role : target.role,
      description:
        body.description !== undefined
          ? body.description
          : body.persona !== undefined
            ? body.persona
            : target.persona,
      budget: body.budget !== undefined ? body.budget : existingCfg.budget,
      tags: body.tags !== undefined ? body.tags : existingCfg.tags,
    }

    const validated = validateSubagentInput(mergedInput)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }

    const nameCollision = current.rows.some(
      (r) =>
        r.id !== target.id &&
        r.display_name.trim().toLowerCase() ===
          validated.value.displayName.toLowerCase(),
    )
    if (nameCollision) {
      return NextResponse.json(
        { error: "An agent with that name already exists in your workspace." },
        { status: 409 },
      )
    }

    const nextConfig: Record<string, unknown> = {
      ...existingCfg,
      tags: validated.value.tags,
    }

    if (validated.value.budget === undefined) {
      delete nextConfig.budget
    } else {
      nextConfig.budget = validated.value.budget
    }

    const isDefaultSpecialist = DEFAULT_SWARM_SPECIALISTS.some(
      (s) => s.runtimeAgent === target.runtime_agent,
    )
    if (target.kind === "chief_of_staff") {
      nextConfig.monogram = "CS"
    } else if (!isDefaultSpecialist) {
      nextConfig.monogram = deriveMonogram({
        kind: "subagent",
        display_name: validated.value.displayName,
        runtime_agent: target.runtime_agent,
      })
    } else if (typeof nextConfig.monogram !== "string") {
      nextConfig.monogram = deriveMonogram({
        kind: "subagent",
        display_name: validated.value.displayName,
        runtime_agent: target.runtime_agent,
      })
    }

    const { data: updated, error: updateError } = await auth.supabase
      .from("agents")
      .update({
        display_name: validated.value.displayName,
        role: validated.value.role,
        persona: validated.value.persona,
        config: nextConfig,
        updated_at: new Date().toISOString(),
      })
      .eq("id", target.id)
      .eq("workspace_id", auth.workspaceId)
      .select("id, kind, display_name, role, persona, runtime_agent, config")
      .single()

    if (updateError) {
      if (updateError.code === "23505") {
        return NextResponse.json(
          { error: "An agent with that name already exists in your workspace." },
          { status: 409 },
        )
      }
      return NextResponse.json({ error: updateError.message }, { status: 400 })
    }

    return NextResponse.json(mapAgentRowToData(updated as StoredAgentRow))
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update agent"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const url = new URL(request.url)
  let targetId = url.searchParams.get("id")?.trim() || undefined

  if (!targetId) {
    try {
      const body = (await request.json()) as Record<string, unknown>
      if (typeof body.dbId === "string" && body.dbId.trim()) {
        targetId = body.dbId.trim()
      } else if (typeof body.id === "string" && body.id.trim()) {
        targetId = body.id.trim()
      }
    } catch {
      // No JSON body provided
    }
  }

  if (!targetId) {
    return NextResponse.json({ error: "Missing agent id" }, { status: 400 })
  }

  if (!hasSupabaseConfig()) {
    const agents = await readFallbackAgents()
    const target = agents.find(
      (a) =>
        a.dbId === targetId ||
        a.id === targetId ||
        a.runtimeAgent === targetId,
    )
    if (!target) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 })
    }
    if (target.isChief) {
      return NextResponse.json(
        { error: "Your Chief of Staff cannot be removed." },
        { status: 400 },
      )
    }
    const nextAgents = agents.filter((a) => a !== target)
    await writeFallbackAgents(nextAgents)
    return NextResponse.json({ ok: true })
  }

  try {
    const auth = await requireAuthedWorkspace()
    if (!auth.ok) return auth.response

    const current = await fetchWorkspaceAgentRows(auth.supabase, auth.workspaceId)
    if (current.error) {
      return NextResponse.json({ error: current.error }, { status: 500 })
    }

    const target = current.rows.find(
      (r) => r.id === targetId || r.runtime_agent === targetId,
    )
    if (!target) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 })
    }

    if (target.kind === "chief_of_staff") {
      return NextResponse.json(
        { error: "Your Chief of Staff cannot be removed." },
        { status: 400 },
      )
    }

    const { error: deleteError } = await auth.supabase
      .from("agents")
      .delete()
      .eq("id", target.id)
      .eq("workspace_id", auth.workspaceId)

    if (deleteError) {
      return NextResponse.json({ error: deleteError.message }, { status: 400 })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to remove agent"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
