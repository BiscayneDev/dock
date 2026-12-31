type Member = {key:string;displayName:string;isChief:boolean}

export function codingAgent(roster:Member[], speaker:Member) {
  if (!speaker.isChief) return speaker
  const peers = roster.filter(a => !a.isChief)
  return peers.find(a => a.key === "builder")
    ?? peers.find(a => /^(builder|engineer|software engineer)$/i.test(a.key) ||
                       /^(builder|engineer|software engineer)$/i.test(a.displayName))
}

// Startup and creative teams have Designer; dev teams have Frontend. The
// seeded Growth specialist owns positioning and design critique. Don't infer
// this role from editable display names, tags, a prompt, or a generic writer.
export type DesignKey = "designer" | "frontend" | "deal-flow"
export function designAgent(roster: readonly Member[], chief: Member, coderKey: string, request: string): DesignKey | undefined {
  if (!chief.isChief) return
  const positioning = /\b(?:landing page|product page|brand|positioning|headline|cta|call[ -]to[ -]action|tagline|launch page)\b/i.test(request)
  const priority: DesignKey[] = positioning ? ["designer", "deal-flow", "frontend"] : ["designer", "frontend", "deal-flow"]
  for (const key of priority) {
    const matches = roster.filter(member => member.key === key)
    if (matches.length === 1 && matches[0].isChief === false && key !== chief.key && key !== coderKey) return key
  }
}
