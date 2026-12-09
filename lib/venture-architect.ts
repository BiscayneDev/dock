import { inferenceChat } from "@/lib/inference"
import { CHIEF_RUNTIME_AGENT } from "@/lib/tenancy"
import {
  MAX_PITCH_CHARS,
  fallbackArchitectPitch,
  parseArchitectResponse,
  type VentureArchitectResult,
} from "@/lib/venture-architect-pure"

export type { VentureArchitectResult }

const ARCHITECT_SYSTEM = [
  "You are an elite YC co-founder and Venture Architect inside Dock (an AI company launch OS).",
  "A founder just pasted their raw business idea. Your job is to synthesize it into a razor-sharp company thesis, a sharp co-founder kickoff message, and 4 bespoke Day-1 agent swarm missions tailored specifically to THIS business.",
  "",
  "Return ONLY valid JSON matching this exact shape (no prose outside the JSON):",
  "{",
  '  "name": "Short, memorable working company name (2-3 words max)",',
  '  "nameOptions": ["Option 1", "Option 2", "Option 3"],',
  '  "oneLiner": "Crisp 1-sentence positioning statement (max 240 chars)",',
  '  "icp": "Exact first buyer persona who feels this pain today (max 240 chars)",',
  '  "painPoint": "What they hate paying/waiting for today (max 240 chars)",',
  '  "wedgeOffer": "Narrowest week-1 paid deliverable to launch first (max 240 chars)",',
  '  "pricing": "Concrete starter pricing & monetization hypothesis (max 130 chars)",',
  '  "advantage": "Why this AI-native approach beats legacy incumbents (max 240 chars)",',
  '  "biggestRisk": "The #1 existential, regulatory, or distribution risk to solve first (max 240 chars)",',
  '  "chiefOpeningMessage": "Direct co-founder kickoff (<130 words). NEVER recite or parrot their pitch back. Name the #1 strategic tension or trap in this specific business in 1-2 sentences, then ask 3 concise numbered questions to lock the week-1 wedge, unfair angle/partners, and 30-day win.",',
  '  "missions": [',
  '    { "stageId": "idea", "title": "Specific mission 1 title", "description": "1-line description", "swarmGoal": "Actionable 4-agent swarm goal specific to this business (max 260 chars)" },',
  '    { "stageId": "build", "title": "Specific mission 2 title", "description": "1-line description", "swarmGoal": "Actionable swarm goal (include render_html_preview if building a landing page/prototype)" },',
  '    { "stageId": "identity", "title": "Specific mission 3 title", "description": "1-line description", "swarmGoal": "Actionable swarm goal specific to partners, brand, or legal/ops setup" },',
  '    { "stageId": "sell", "title": "Specific mission 4 title", "description": "1-line description", "swarmGoal": "Actionable first-25 customer acquisition / outreach plan (planning only, do not auto-send)" }',
  "  ]",
  "}",
  "",
  "Rules:",
  "- Be hyper-specific to the founder's exact industry, workflow, pricing, and mechanics. Never emit generic startup boilerplate.",
  "- For payments/checkout in Dock, prefer USDC / MoonPay Commerce or x402 where relevant; never invent fake metrics.",
].join("\n")

export async function architectVentureFromPitch(
  rawPitch: string,
): Promise<VentureArchitectResult> {
  const pitch = rawPitch.trim().slice(0, MAX_PITCH_CHARS)
  if (!pitch) return fallbackArchitectPitch("")

  try {
    const response = await inferenceChat({
      message: `Founder pitch:\n\n${pitch}`,
      agent: CHIEF_RUNTIME_AGENT,
      system: ARCHITECT_SYSTEM,
    })
    if (response && response.trim().length > 0) {
      return parseArchitectResponse(response, pitch)
    }
  } catch {
    // Fall back deterministically if inference is unavailable.
  }

  return fallbackArchitectPitch(pitch)
}
