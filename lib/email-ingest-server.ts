import type { SupabaseClient } from "@supabase/supabase-js"
import { resolveWorkspaceGoogleAccessToken, searchGmailMessages } from "@/lib/google-connect-server"
import { buildDocFields, supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { buildEmailDocSpec } from "@/lib/email-knowledge"

// Server-side orchestration for email → knowledge ingestion. Shared by the HTTP route and the
// MCP tool so both paths dedupe, validate and write identically. Never throws: returns a typed
// result so a caller can report a clean failure.

export interface EmailIngestResult {
  ok: boolean
  reason?: "no_google" | "google_failed" | "search_failed" | "write_failed"
  error?: string
  query: string
  ingested: Array<{ docId: string; title: string; messageId: string }>
  skipped: Array<{ messageId: string; reason: "empty" | "exists" }>
}

const DEFAULT_QUERY = "in:inbox newer_than:7d"

export async function ingestEmailToKnowledge(params: {
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  query?: string
  max?: number
}): Promise<EmailIngestResult> {
  const query = (params.query ?? "").trim() || DEFAULT_QUERY
  const max = Math.max(1, Math.min(10, Math.trunc(params.max ?? 10)))
  const result: EmailIngestResult = { ok: false, query, ingested: [], skipped: [] }

  let accessToken: string
  try {
    const auth = await resolveWorkspaceGoogleAccessToken(params.admin, { workspaceId: params.workspaceId })
    if (!auth) return { ...result, reason: "no_google", error: "Connect Google for this workspace first." }
    accessToken = auth.accessToken
  } catch (error) {
    return { ...result, reason: "google_failed", error: error instanceof Error ? error.message : "Google token unavailable" }
  }

  let messages: Awaited<ReturnType<typeof searchGmailMessages>>
  try {
    messages = await searchGmailMessages(accessToken, { query, maxResults: max })
  } catch (error) {
    return { ...result, reason: "search_failed", error: error instanceof Error ? error.message : "Gmail search failed" }
  }

  const repo = supabaseKnowledgeRepo(params.admin)
  const nowIso = new Date().toISOString()
  for (const message of messages) {
    const spec = buildEmailDocSpec(
      { id: message.id, from: message.from, subject: message.subject, date: message.date, snippet: message.snippet },
      nowIso,
    )
    if (!spec) {
      result.skipped.push({ messageId: message.id, reason: "empty" })
      continue
    }
    try {
      const existing = await repo.getDocByDocId(params.workspaceId, spec.docId)
      if (existing) {
        result.skipped.push({ messageId: message.id, reason: "exists" })
        continue
      }
      const built = buildDocFields({
        docId: spec.docId,
        path: spec.path,
        frontmatter: spec.frontmatter,
        body: spec.body,
        now: Date.parse(nowIso),
      })
      await repo.putDoc({ ...built, workspace_id: params.workspaceId, owner_id: params.ownerId })
      result.ingested.push({ docId: built.doc_id, title: spec.frontmatter.title, messageId: message.id })
    } catch (error) {
      return {
        ...result,
        reason: "write_failed",
        error: error instanceof Error ? error.message : "Could not write the knowledge document",
      }
    }
  }

  return { ...result, ok: true }
}
