// Keep display-only parsing independent of server validation and node:crypto.
export const BLOCK = /```brief[ \t]*\r?\n([\s\S]*?)```/g

/** Removes complete brief blocks and any unfinished one still streaming. Safe for live display. */
export function stripBriefBlocks(text: string): string {
  const closed = text.replace(BLOCK, "")
  const open = closed.indexOf("```brief")
  return (open === -1 ? closed : closed.slice(0, open)).replace(/\n{3,}/g, "\n\n").trim()
}

// The editable BriefCard draft is the only automatic reference syntax. A
// pasted UUID, quoted transcript, or arbitrary mention never hydrates a brief.
// Invalid/incomplete card drafts must not silently stage context-free work.
export function referencedBrief(prompt: string) {
  const text = prompt.trim().replace(/\r\n/g, "\n")
  const revision = text.startsWith("Stage one new brief for review. Leave the original proposal pending.")
  const followUp = text.startsWith("Help me plan a follow-up in chat. Leave the current work unchanged.")
  if (!revision && !followUp) return undefined
  const lines = text.split("\n")
  const lead = revision ? "Stage one new brief for review. Leave the original proposal pending."
    : "Help me plan a follow-up in chat. Leave the current work unchanged."
  const id = /^Original brief #([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.exec(lines[1] ?? "")?.[1]
  const change = lines.slice(4).join("\n")
  const label = revision ? "Requested changes —" : "My question —"
  if (lines[0] !== lead || !id || !/^Specialist budget cap · \$[\d,.]+$/.test(lines[2] ?? "") ||
      lines[3] !== "" || !change.startsWith(label) || !change.slice(label.length).trim()) return null
  const request = change.slice(label.length).trim()
  const readOnly = /^(?:actually[,]?\s+)?(?:please\s+)?(?:explain only|just explain)(?:[.!\s]|$)/i.test(request)
  // A negated generated draft must never inherit the static "Stage" lead.
  // Accept unambiguous courtesy suffixes; mixed instructions also veto staging
  // and get a deterministic invitation to send a fresh plain message.
  const withdrawal = /^(?:actually(?:\s*[,;:—–-]\s*|\s+))?(?:please(?:,\s*|\s+))?(?:never mind|nevermind|withdraw (?:this|the) request|cancel (?:this|the) request)\b/i.exec(request)
  const withdrawn = !!withdrawal && /^[\s,.!;—–-]*(?:(?:please|thanks|thank you)[\s,.!;—–-]*){0,2}$/i.test(request.slice(withdrawal[0].length))
  return { id: id.toLowerCase(), revision, readOnly, withdrawalPrefix: !!withdrawal, withdrawn }
}
