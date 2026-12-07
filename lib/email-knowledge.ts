/**
 * Email → knowledge document specs. Pure module: no runtime imports, no I/O.
 *
 * An email becomes an OKF `domain` document with the sender, date and body, plus a source
 * pointing at the Gmail message id so a later curator pass can re-verify it. Documents are
 * generated (not human-verified), so they land as `unverified` until someone confirms them.
 */

export interface EmailIngestInput {
  id: string
  from: string
  subject: string
  date: string
  snippet: string
}

export interface EmailKnowledgeSource {
  id: string | null
  resource: string | null
  title: string | null
  author: string | null
  usage_count: number | null
  last_modified: string | null
  extensions: Record<string, unknown>
}

export interface EmailDocFrontmatter {
  type: "domain"
  title: string
  description: string
  resource: null
  tags: string[]
  status: "active"
  timestamp: null
  stale_after: string
  superseded_by: null
  generated: { by: string; at: string; extensions: Record<string, unknown> }
  verified: Array<{ by: string; at: string; extensions: Record<string, unknown> }>
  sources: EmailKnowledgeSource[]
  extensions: Record<string, unknown>
}

export interface EmailDocSpec {
  docId: string
  path: string
  frontmatter: EmailDocFrontmatter
  body: string
}

const DOC_STALE_DAYS = 90

function clampInline(value: string, max: number): string {
  const clean = (value ?? "").replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

function slug(value: string): string {
  const clean = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  return clean.slice(0, 64)
}

/**
 * Build the document spec, or null when the message has nothing worth keeping
 * (no id, or a subject and snippet that are both blank).
 */
export function buildEmailDocSpec(input: EmailIngestInput, nowIso: string): EmailDocSpec | null {
  if (!input || typeof input.id !== "string" || !input.id.trim()) return null
  const id = input.id.trim()
  const subject = clampInline(input.subject || "", 160)
  const snippet = clampInline(input.snippet || "", 2000)
  if (!subject && !snippet) return null

  const from = clampInline(input.from || "", 200)
  const date = clampInline(input.date || "", 80)
  const dateMs = date ? Date.parse(date) : Number.NaN
  const isoDate = Number.isFinite(dateMs) ? new Date(dateMs).toISOString() : null
  // OKF actors must be `<producer>/<version>` or `<scheme>:<id>` — keep the address, not the display name.
  const address = (from.match(/<([^>\s]+)>/)?.[1] ?? from.match(/([^\s<>,]+@[^\s<>,]+)/)?.[1] ?? "").trim()
  const docId = `email/gmail-${slug(id) || "message"}`
  const title = subject || "(no subject)"
  const description = clampInline(snippet || `Email from ${from || "an unknown sender"}.`, 240)
  const at = nowIso
  const staleAfter = new Date(Date.parse(nowIso) + DOC_STALE_DAYS * 86_400_000).toISOString().slice(0, 10)
  const gmailUrl = `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`

  const body = [
    `# ${title}`,
    "",
    `**From:** ${from || "unknown"}`,
    `**Date:** ${date || "unknown"}`,
    "",
    snippet || "_No preview text available._",
    "",
    "---",
    `Captured from Gmail message [${id}](${gmailUrl}).`,
  ].join("\n")

  return {
    docId,
    path: `${docId}.md`,
    frontmatter: {
      type: "domain",
      title,
      description,
      resource: null,
      tags: ["email", "ingested"],
      status: "active",
      timestamp: null,
      stale_after: staleAfter,
      superseded_by: null,
      generated: { by: "agent:dock-ingest", at, extensions: {} },
      verified: [],
      sources: [
        {
          id,
          resource: `gmail:${id}`,
          title,
          author: address ? `email:${address}` : null,
          usage_count: null,
          last_modified: isoDate,
          extensions: { type: "email" },
        },
      ],
      extensions: { messageId: id, from, date },
    },
    body,
  }
}
