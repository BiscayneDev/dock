/**
 * Inbox email shaping. Pure module: no runtime imports, no I/O.
 *
 * Gmail is an advisory source — it never decides what the inbox means. This module only
 * turns provider rows into the shape the inbox renders, drops obvious machine mail, and
 * de-duplicates by message id so a refresh cannot double-count.
 */

export interface GmailMessageLike {
  id: string
  subject: string
  from: string
  date: string
  snippet: string
}

export interface InboxEmail {
  id: string
  from: string
  fromName: string
  subject: string
  snippet: string
  date: string
  /** False for newsletters, notifications and other machine senders. */
  signal: boolean
}

const NOISE_PATTERNS = [
  "noreply",
  "no-reply",
  "newsletter",
  "notifications@",
  "updates@",
  "donotreply",
  "do-not-reply",
  "mailer@",
  "bounce@",
  "support@",
  "automated@",
  "alert@",
]

export function isNoiseSender(from: string): boolean {
  const lower = typeof from === "string" ? from.toLowerCase() : ""
  return NOISE_PATTERNS.some((pattern) => lower.includes(pattern))
}

/** "John Doe <john@example.com>" → "John Doe"; "john@example.com" → "john". */
export function senderDisplayName(from: string): string {
  if (typeof from !== "string") return ""
  const named = from.match(/^([^<]+)</)
  if (named) return named[1].trim()
  const local = from.match(/([^@<\s]+)@/)
  if (local) return local[1]
  return from.trim()
}

/**
 * Map provider messages to inbox rows: de-duplicate by id, drop machine senders, keep the
 * provider's order (usually newest first), cap the result.
 */
export function toInboxEmails(messages: readonly GmailMessageLike[], limit = 5): InboxEmail[] {
  const max = Math.max(1, Math.min(20, Math.trunc(limit)))
  const seen = new Set<string>()
  const out: InboxEmail[] = []
  for (const message of messages) {
    if (!message || typeof message.id !== "string" || !message.id) continue
    if (seen.has(message.id)) continue
    seen.add(message.id)
    const from = typeof message.from === "string" ? message.from : ""
    const noise = isNoiseSender(from)
    if (noise) continue
    out.push({
      id: message.id,
      from,
      fromName: senderDisplayName(from),
      subject: message.subject || "(no subject)",
      snippet: message.snippet || "",
      date: message.date || new Date().toISOString(),
      signal: true,
    })
    if (out.length >= max) break
  }
  return out
}
