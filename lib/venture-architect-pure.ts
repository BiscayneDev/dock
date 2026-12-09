/**
 * Pure Venture Architect parser & deterministic fallback.
 *
 * ZERO runtime imports so `node --test` runs this directly under Node 25.
 * Converts a raw multi-paragraph founder pitch (up to 4,000 chars) into a
 * structured company thesis, sharp co-founder kickoff message, and 4 bespoke
 * launch swarm missions tailored to the exact business.
 */

import type { CustomPlaybookMission, PlaybookStageId } from "./venture-playbook.ts"

export const MAX_PITCH_CHARS = 4000

export interface VentureArchitectResult {
  name: string
  nameOptions: string[]
  oneLiner: string
  icp: string
  painPoint: string
  wedgeOffer: string
  pricing: string
  advantage: string
  biggestRisk: string
  chiefOpeningMessage: string
  missions: CustomPlaybookMission[]
}

const VALID_STAGES = new Set<PlaybookStageId>(["idea", "identity", "build", "sell"])

function cleanStr(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  return value.replace(/\s+/g, " ").trim().slice(0, max)
}

function cleanMultiline(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  return value.trim().slice(0, max)
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed

  const firstBrace = candidate.indexOf("{")
  const lastBrace = candidate.lastIndexOf("}")
  if (firstBrace === -1 || lastBrace <= firstBrace) return null

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function deriveWorkingName(pitch: string): string {
  const firstLine = pitch
    .split(/\n+/)
    .map((l) => l.trim())
    .find(Boolean) ?? ""
  const beforeColon = firstLine.includes(":") ? firstLine.split(":")[0].trim() : firstLine
  const clean = beforeColon.replace(/^["'“”]+|["'“”]+$/g, "").trim()
  if (clean.length >= 3 && clean.length <= 48) return clean
  const words = pitch
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join(" ")
  return words.slice(0, 48) || "New venture"
}

function deriveOneLiner(pitch: string, name: string): string {
  const compact = pitch.replace(/\s+/g, " ").trim()
  if (compact.length <= 240) return compact
  const sentences = compact.split(/(?<=[.!?])\s+/).filter(Boolean)
  let out = ""
  for (const s of sentences) {
    if ((out ? `${out} ${s}` : s).length <= 240) {
      out = out ? `${out} ${s}` : s
    } else {
      break
    }
  }
  if (out.length >= 24) return out
  return `${name}: ${compact.slice(0, 220)}`.slice(0, 240)
}

export function fallbackArchitectPitch(rawPitch: string): VentureArchitectResult {
  const pitch = rawPitch.trim().slice(0, MAX_PITCH_CHARS)
  const name = deriveWorkingName(pitch)
  const oneLiner = deriveOneLiner(pitch, name)

  return {
    name,
    nameOptions: [name],
    oneLiner,
    icp: `Early buyers directly experiencing the problem described in "${name}".`,
    painPoint: oneLiner,
    wedgeOffer: `Focused week-1 productized deliverable for ${name} before expanding scope.`,
    pricing: "Fixed-fee starter sprint (USDC / invoice)",
    advantage: "AI-native execution speed and workflow automation over legacy manual providers.",
    biggestRisk: "Distribution and trust with first 10 buyers — validate the narrowest paid wedge before building broadly.",
    chiefOpeningMessage: [
      `I've mapped your pitch for ${name} into an initial thesis and staged your first research swarm ($0 draft until you approve).`,
      "",
      "Before we run it, give me your sharp take on three things:",
      "1. What is the single highest-urgency deliverable a buyer will pay for this week?",
      "2. What distribution edge or partner network do you already have (or need us to map)?",
      "3. What does a concrete 30-day win look like?",
    ].join("\n"),
    missions: [
      {
        id: "mission-1",
        stageId: "idea",
        title: `Map the market & provider stack for ${name}`,
        description: "Research the exact incumbents, pricing benchmarks, and standard third-party providers buyers use today.",
        swarmGoal: `Research and map the incumbent pricing, standard third-party provider requirements, and fastest switching wedge for "${name}": ${oneLiner}`,
      },
      {
        id: "mission-2",
        stageId: "build",
        title: `Design the week-1 intake & landing page`,
        description: "Build a conversion-ready landing page mockup with an intake workflow and clear fixed-fee offer.",
        swarmGoal: `Design and build a conversion-ready landing page and intake workflow mockup (using render_html_preview) for "${name}" solving: ${oneLiner}`,
      },
      {
        id: "mission-3",
        stageId: "identity",
        title: `Map specialist partner network & referral economics`,
        description: "Identify top specialist partners to collaborate with and draft the referral/handoff playbook.",
        swarmGoal: `Identify 15-20 specialist partners and design the partner handoff and referral fee structure for "${name}": ${oneLiner}`,
      },
      {
        id: "mission-4",
        stageId: "sell",
        title: `Build first-25 target customer outreach plan`,
        description: "Assemble the first-25 buyer cohort, communities, and personalized outreach drafts (no auto-send).",
        swarmGoal: `Build a first-25 target customer outreach plan and personalized message templates (planning only, do not send) for "${name}": ${oneLiner}`,
      },
    ],
  }
}

export function parseArchitectResponse(
  rawText: string,
  rawPitch: string,
): VentureArchitectResult {
  const fallback = fallbackArchitectPitch(rawPitch)
  const parsed = extractJsonObject(rawText)
  if (!parsed) return fallback

  const name = cleanStr(parsed.name, 64) || fallback.name
  const nameOptionsRaw = Array.isArray(parsed.nameOptions)
    ? parsed.nameOptions.map((x) => cleanStr(x, 48)).filter(Boolean)
    : []
  const nameOptions = Array.from(new Set([name, ...nameOptionsRaw])).slice(0, 4)

  const oneLiner = cleanStr(parsed.oneLiner, 260) || fallback.oneLiner
  const icp = cleanStr(parsed.icp, 260) || fallback.icp
  const painPoint = cleanStr(parsed.painPoint, 260) || fallback.painPoint
  const wedgeOffer = cleanStr(parsed.wedgeOffer, 260) || fallback.wedgeOffer
  const pricing = cleanStr(parsed.pricing, 140) || fallback.pricing
  const advantage = cleanStr(parsed.advantage, 260) || fallback.advantage
  const biggestRisk = cleanStr(parsed.biggestRisk, 260) || fallback.biggestRisk
  const chiefOpeningMessage =
    cleanMultiline(parsed.chiefOpeningMessage, 1100) || fallback.chiefOpeningMessage

  const rawMissions = Array.isArray(parsed.missions) ? parsed.missions : []
  const missions: CustomPlaybookMission[] = []
  for (let i = 0; i < rawMissions.length && missions.length < 4; i++) {
    const item = rawMissions[i] as Record<string, unknown> | null
    if (!item || typeof item !== "object") continue
    const title = cleanStr(item.title, 90)
    const description = cleanStr(item.description, 180)
    const swarmGoal = cleanStr(item.swarmGoal, 280)
    const stageRaw = typeof item.stageId === "string" ? item.stageId.trim() : ""
    const stageId: PlaybookStageId = VALID_STAGES.has(stageRaw as PlaybookStageId)
      ? (stageRaw as PlaybookStageId)
      : i === 0
        ? "idea"
        : i === 1
          ? "build"
          : i === 2
            ? "identity"
            : "sell"
    if (title && swarmGoal) {
      missions.push({
        id: `mission-${missions.length + 1}`,
        stageId,
        title,
        description: description || swarmGoal.slice(0, 140),
        swarmGoal,
      })
    }
  }

  return {
    name,
    nameOptions,
    oneLiner,
    icp,
    painPoint,
    wedgeOffer,
    pricing,
    advantage,
    biggestRisk,
    chiefOpeningMessage,
    missions: missions.length >= 2 ? missions : fallback.missions,
  }
}
