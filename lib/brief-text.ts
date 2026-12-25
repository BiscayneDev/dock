// Keep display-only parsing independent of server validation and node:crypto.
export const BLOCK = /```brief[ \t]*\r?\n([\s\S]*?)```/g

/** Removes complete brief blocks and any unfinished one still streaming. Safe for live display. */
export function stripBriefBlocks(text: string): string {
  const closed = text.replace(BLOCK, "")
  const open = closed.indexOf("```brief")
  return (open === -1 ? closed : closed.slice(0, open)).replace(/\n{3,}/g, "\n\n").trim()
}
