import { inferenceChat } from "@/lib/inference"
import { CHIEF_RUNTIME_AGENT } from "@/lib/tenancy"
import { buildChiefPrompt, type ProfileView, type RuleView } from "@/lib/onboarding-server"

// The Chief's opening message for a new venture. Sharp co-founder kickoff, never a form recap.

export interface VentureSummary {
  name: string
  profile: ProfileView | null
  rules: RuleView[]
}

const MAX_CHARS = 1200

/** Deterministic fallback when no model is configured or the call fails. Never regurgitates onboarding fields. */
export function fallbackIntro(v: VentureSummary): string {
  const goal = v.profile?.goal?.trim() || v.name
  return [
    `I have your brief for ${v.name}. Before I put the team to work on "${goal}", let's sharpen the strategy so the first swarm hits the right target.`,
    "",
    "1. What's the single hair-on-fire wedge you want to nail first instead of boiling the ocean?",
    "2. What's your unfair angle — why will buyers switch to you over what they do today?",
    "3. What does a concrete win in the next 30 days look like?",
  ].join("\n")
}

/** Writes the opening message with the chat model. Falls back to fallbackIntro on any failure. */
export async function ventureIntro(v: VentureSummary): Promise<string> {
  const block = buildChiefPrompt(null, [], { name: v.name, profile: v.profile, rules: v.rules })
  const system = [
    block ?? `Current project: ${v.name}`,
    "",
    "You are the founder's sharp Chief of Staff kicking off a brand-new venture.",
    "The founder can already see their saved brief right next to this chat.",
    "",
    "Write the opening message. Strict rules:",
    "- NEVER recite, summarize, or parrot back their onboarding answers (do not list their stage, pricing model, acquisition channel, or rules back to them).",
    "- Skip cheesy greetings like 'Hey! I'm your Chief of Staff for...'. Start immediately with substance.",
    "- Open with 1–2 direct sentences naming the sharpest strategic tension or trap in this specific venture idea (based on what they are building).",
    "- Then ask 3 concise, numbered, high-leverage questions specific to this venture to draw out: (1) their narrowest week-1 paid wedge, (2) their unfair angle or distribution edge, and (3) what a concrete 30-day win looks like so the swarm has real direction.",
    "- Keep the entire message under 130 words. Sound like a top-tier YC co-founder, not a form-reading assistant.",
    "- Do not invent metrics, customers, or results.",
  ].join("\n")
  try {
    const text = await inferenceChat({
      message: "Write the opening message now.",
      agent: CHIEF_RUNTIME_AGENT,
      system,
    })
    const clean = text?.trim()
    if (clean) return clean.slice(0, MAX_CHARS)
  } catch {
    // fall through to the deterministic text
  }
  return fallbackIntro(v)
}
