import { NextResponse } from "next/server"
import {
  CHIEF_RUNTIME_AGENT,
  currentUser,
  ensureWorkspace,
  sessionClient,
} from "@/lib/tenancy"
import {
  assistantContext,
  isUuid,
  listAssistantMessages,
} from "@/lib/assistant-store"
import { inferenceChat } from "@/lib/inference"
import { extractJsonObject } from "@/lib/venture-architect-pure"
import {
  loadHydratedVenturePlaybook,
  loadVenturePlaybookState,
  saveVenturePlaybookState,
} from "@/lib/venture-playbook-server"
import type { CustomPlaybookMission, PlaybookStageId } from "@/lib/venture-playbook"

export const dynamic = "force-dynamic"
export const maxDuration = 45

const VALID_STAGES = new Set<PlaybookStageId>(["idea", "identity", "build", "sell"])

function cleanOpt(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null
  const t = v.replace(/\s+/g, " ").trim()
  return t.length > 0 ? t.slice(0, max) : null
}

const REFINE_SYSTEM = [
  "You update a founder's live Venture Blueprint based on their latest conversation with their Chief of Staff.",
  "Return ONLY valid JSON with the updated fields. Keep any field unchanged if the conversation did not add new information about it.",
  "{",
  '  "companyName": "string (optional updated name)",',
  '  "tagline": "string (1-sentence updated positioning, max 180 chars)",',
  '  "icp": "string (exact updated buyer, max 260 chars)",',
  '  "offer": "string (updated week-1 paid wedge, max 260 chars)",',
  '  "pricing": "string (updated pricing model, max 130 chars)",',
  '  "advantage": "string (updated unfair angle, max 260 chars)",',
  '  "biggestRisk": "string (updated #1 risk or mitigation status, max 260 chars)",',
  '  "customMissions": [',
  '    { "id": "mission-1", "stageId": "idea|identity|build|sell", "title": "...", "description": "...", "swarmGoal": "..." }',
  "  ]",
  "}",
  "Rules:",
  "- Incorporate concrete specifics the founder just gave (partner names, exact providers, price points, target niches).",
  "- Never invent facts the founder didn't state.",
].join("\n")

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await sessionClient()
  const user = await currentUser(supabase)
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 })

  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: "Invalid venture id" }, { status: 400 })

  const ws = await ensureWorkspace(supabase, user)
  const { data: project } = await supabase
    .from("projects")
    .select("id, name, goal")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle()

  if (!project) {
    return NextResponse.json({ error: "Venture not found" }, { status: 404 })
  }

  const body = (await request.json().catch(() => ({}))) as { conversationId?: string }
  const savedState = await loadVenturePlaybookState(supabase, ws.id, id)

  const ctx = await assistantContext()
  let transcript = ""
  if (ctx && body.conversationId && isUuid(body.conversationId)) {
    const msgs = await listAssistantMessages(ctx, body.conversationId, 16).catch(() => [])
    transcript = msgs
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
      .slice(-10)
      .map((m) => `${m.role === "user" ? "Founder" : "Chief"}: ${m.content.trim()}`)
      .join("\n\n")
      .slice(0, 6000)
  }

  if (!transcript) {
    const playbook = await loadHydratedVenturePlaybook(supabase, ws.id, id)
    return NextResponse.json({ ok: true, updated: false, playbook })
  }

  try {
    const raw = await inferenceChat({
      agent: CHIEF_RUNTIME_AGENT,
      system: REFINE_SYSTEM,
      message: `Current blueprint:\n${JSON.stringify({
        companyName: savedState.companyName || project.name,
        tagline: savedState.tagline || project.goal,
        icp: savedState.icp,
        offer: savedState.offer,
        pricing: savedState.pricing,
        advantage: savedState.advantage,
        biggestRisk: savedState.biggestRisk,
        customMissions: savedState.customMissions ?? [],
      })}\n\nRecent conversation:\n${transcript}`,
    })

    const parsed = raw ? extractJsonObject(raw) : null
    if (!parsed) {
      const playbook = await loadHydratedVenturePlaybook(supabase, ws.id, id)
      return NextResponse.json({ ok: true, updated: false, playbook })
    }

    let nextMissions: CustomPlaybookMission[] = savedState.customMissions ?? []
    if (Array.isArray(parsed.customMissions) && parsed.customMissions.length > 0) {
      const built: CustomPlaybookMission[] = []
      for (let i = 0; i < parsed.customMissions.length && built.length < 4; i++) {
        const rec = parsed.customMissions[i] as Record<string, unknown> | null
        if (!rec || typeof rec !== "object") continue
        const mId = cleanOpt(rec.id, 40) || `mission-${i + 1}`
        const title = cleanOpt(rec.title, 90)
        const swarmGoal = cleanOpt(rec.swarmGoal, 280)
        const stageRaw = typeof rec.stageId === "string" ? rec.stageId.trim() : ""
        const stageId: PlaybookStageId = VALID_STAGES.has(stageRaw as PlaybookStageId)
          ? (stageRaw as PlaybookStageId)
          : (savedState.customMissions?.[i]?.stageId ?? "idea")
        if (title && swarmGoal) {
          const prevLinked =
            savedState.customMissionBriefIds?.[mId] ??
            savedState.customMissions?.find((m) => m.id === mId)?.linkedBriefId ??
            null
          built.push({
            id: mId,
            stageId,
            title,
            description: cleanOpt(rec.description, 180) ?? "",
            swarmGoal,
            linkedBriefId: prevLinked,
          })
        }
      }
      if (built.length >= 2) nextMissions = built
    }

    const nextState = {
      ...savedState,
      companyName: cleanOpt(parsed.companyName, 80) ?? savedState.companyName,
      tagline: cleanOpt(parsed.tagline, 180) ?? savedState.tagline,
      icp: cleanOpt(parsed.icp, 280) ?? savedState.icp,
      offer: cleanOpt(parsed.offer, 280) ?? savedState.offer,
      pricing: cleanOpt(parsed.pricing, 140) ?? savedState.pricing,
      advantage: cleanOpt(parsed.advantage, 280) ?? savedState.advantage,
      biggestRisk: cleanOpt(parsed.biggestRisk, 260) ?? savedState.biggestRisk,
      customMissions: nextMissions,
      updatedAt: new Date().toISOString(),
    }

    await saveVenturePlaybookState(supabase, ws.id, user.id, id, nextState)
    const playbook = await loadHydratedVenturePlaybook(supabase, ws.id, id)
    return NextResponse.json({ ok: true, updated: true, playbook })
  } catch {
    const playbook = await loadHydratedVenturePlaybook(supabase, ws.id, id)
    return NextResponse.json({ ok: true, updated: false, playbook })
  }
}
