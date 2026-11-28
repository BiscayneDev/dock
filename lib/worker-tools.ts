import { jsonSchema, tool, type ToolSet } from "ai"
import type { SupabaseClient } from "@supabase/supabase-js"
import { evaluateToolPolicy, type RunMode } from "./tool-permissions.ts"
import { EVENT } from "./task-runs.ts"
import {
  htmlToReadableText,
  parseDuckDuckGoHtml,
  validatePublicFetchUrl,
} from "./worker-tools-pure.ts"
import { supabaseKnowledgeRepo, type DocRow, type KnowledgeRepo } from "./knowledge-store.ts"
import { recordKnowledgeFlag } from "./knowledge-runtime.ts"

const DUCKDUCKGO_HTML_ENDPOINT = "https://html.duckduckgo.com/html/"
const WORKER_USER_AGENT = "Mozilla/5.0 (compatible; DockBot/1.0)"
const FETCH_TIMEOUT_MS = 8_000
const MAX_FETCH_BYTES = 512 * 1024
const MAX_REDIRECTS = 3
const MAX_READABLE_CHARS = 6_000
const SEARCH_FALLBACK_NOTE =
  "Search unavailable right now; proceed with known context and state uncertainty."

export interface DeliverableRecord {
  title: string
  markdown: string
}

export type FlagKnowledgeCaller = (
  admin: SupabaseClient,
  input: { workspaceId: string; ownerId: string; payload: unknown; runId?: string | null },
) => Promise<unknown>

export interface WorkerToolsContext {
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  runId: string
  mode: RunMode
  onDeliverable?: (d: DeliverableRecord) => void
  callFlagKnowledge?: FlagKnowledgeCaller
  deny?: readonly string[]
  ask?: readonly string[]
  allow?: readonly string[]
  recordEvent?: (kind: string, data: Record<string, unknown>) => Promise<void>
  fetchImpl?: typeof fetch
  knowledgeRepo?: Pick<KnowledgeRepo, "listDocs">
}

async function readResponseBounded(res: Response, maxBytes = MAX_FETCH_BYTES): Promise<string> {
  if (!res.body || typeof res.body.getReader !== "function") {
    const full = await res.text()
    return full.slice(0, maxBytes)
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      const remaining = maxBytes - total
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged)
}

function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter(Boolean)
  const multiChar = raw.filter((t) => t.length >= 2)
  const chosen = multiChar.length > 0 ? multiChar : raw
  return Array.from(new Set(chosen))
}

function scoreDocMatch(doc: DocRow, tokens: string[]): number {
  if (tokens.length === 0) return 1
  const header = [doc.doc_id, doc.title ?? "", doc.description ?? "", ...(doc.tags ?? [])]
    .join(" ")
    .toLowerCase()
  const body = (doc.body ?? "").toLowerCase()

  let score = 0
  for (const token of tokens) {
    const inHeader = header.includes(token)
    const inBody = body.includes(token)
    if (inHeader) score += 2
    else if (inBody) score += 1
  }
  return score
}

/**
 * Builds the mode-filtered AI SDK v6 toolset for a cloud worker run.
 * Every tool enforces `evaluateToolPolicy` both at registration time and inside `execute`,
 * and catches operational errors so transient network/store issues never crash `generateText`.
 */
export function buildWorkerTools(ctx: WorkerToolsContext): ToolSet {
  const fetchFn = ctx.fetchImpl ?? globalThis.fetch
  const flagCaller: FlagKnowledgeCaller =
    ctx.callFlagKnowledge ??
    ((admin, input) => recordKnowledgeFlag(supabaseKnowledgeRepo(admin), input))

  const writeEvent =
    ctx.recordEvent ??
    (async (kind: string, data: Record<string, unknown>) => {
      const { error } = await ctx.admin
        .from("task_run_events")
        .insert({ run_id: ctx.runId, kind, data })
      if (error) throw new Error(`event ${kind}: ${error.message}`)
    })

  const isToolAllowed = (name: string): boolean =>
    evaluateToolPolicy({
      mode: ctx.mode,
      tool: name,
      deny: ctx.deny,
      ask: ctx.ask,
      allow: ctx.allow,
    }) === "allow"

  const candidates: ToolSet = {
    web_search: tool({
      description:
        "Search the public web for current facts, competitors, pricing, or documentation. Returns clean HTTPS links and snippets.",
      inputSchema: jsonSchema<{ query: string; limit?: number }>({
        type: "object",
        properties: {
          query: { type: "string", description: "Search query terms" },
          limit: { type: "number", description: "Max results to return (1-8, default 5)" },
        },
        required: ["query"],
        additionalProperties: false,
      }),
      execute: async ({ query, limit }) => {
        if (!isToolAllowed("web_search")) {
          return { results: [], note: "Tool web_search is not permitted in this run mode." }
        }
        const trimmed = typeof query === "string" ? query.trim() : ""
        if (!trimmed) {
          return { results: [], note: "Empty search query." }
        }
        const capped =
          typeof limit === "number" && Number.isFinite(limit)
            ? Math.max(1, Math.min(8, Math.floor(limit)))
            : 5
        try {
          const url = `${DUCKDUCKGO_HTML_ENDPOINT}?q=${encodeURIComponent(trimmed)}`
          const res = await fetchFn(url, {
            method: "GET",
            headers: {
              "User-Agent": WORKER_USER_AGENT,
              Accept: "text/html,application/xhtml+xml",
            },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          })
          if (res.status !== 200) {
            return { results: [], note: SEARCH_FALLBACK_NOTE }
          }
          const html = await readResponseBounded(res, MAX_FETCH_BYTES)
          const results = parseDuckDuckGoHtml(html, capped)
          return { results }
        } catch {
          return { results: [], note: SEARCH_FALLBACK_NOTE }
        }
      },
    }),

    webfetch: tool({
      description:
        "Fetch and read text content from a public https:// URL. Rejects private/internal hosts and validates redirects.",
      inputSchema: jsonSchema<{ url: string }>({
        type: "object",
        properties: {
          url: { type: "string", description: "Public https:// URL to read" },
        },
        required: ["url"],
        additionalProperties: false,
      }),
      execute: async ({ url }) => {
        if (!isToolAllowed("webfetch")) {
          return { ok: false, error: "Tool webfetch is not permitted in this run mode." }
        }
        const firstCheck = validatePublicFetchUrl(url)
        if (!firstCheck.ok) {
          return { ok: false, error: firstCheck.reason }
        }

        try {
          let currentUrl = firstCheck.url
          let finalRes: Response | null = null

          for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const res = await fetchFn(currentUrl, {
              method: "GET",
              headers: {
                "User-Agent": WORKER_USER_AGENT,
                Accept: "text/html, text/plain, application/xhtml+xml;q=0.9, */*;q=0.5",
              },
              redirect: "manual",
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            })

            if (res.status >= 300 && res.status < 400) {
              if (hop === MAX_REDIRECTS) {
                return { ok: false, error: "too_many_redirects" }
              }
              const location = res.headers.get("location")
              if (!location) {
                return { ok: false, error: "redirect_missing_location" }
              }
              let resolvedNext: string
              try {
                resolvedNext = new URL(location, currentUrl).toString()
              } catch {
                return { ok: false, error: "invalid_redirect_url" }
              }
              const redirectCheck = validatePublicFetchUrl(resolvedNext)
              if (!redirectCheck.ok) {
                return { ok: false, error: `redirect_blocked:${redirectCheck.reason}` }
              }
              currentUrl = redirectCheck.url
              continue
            }

            finalRes = res
            break
          }

          if (!finalRes || !finalRes.ok) {
            return { ok: false, error: `http_${finalRes?.status ?? 0}` }
          }

          const raw = await readResponseBounded(finalRes, MAX_FETCH_BYTES)
          const content = htmlToReadableText(raw, MAX_READABLE_CHARS)
          return { ok: true, url: currentUrl, content }
        } catch (err) {
          const message = err instanceof Error ? err.message : "fetch_failed"
          return { ok: false, error: message }
        }
      },
    }),

    memory: tool({
      description:
        "Recall verified workspace knowledge documents matching a topic or keywords.",
      inputSchema: jsonSchema<{ query: string }>({
        type: "object",
        properties: {
          query: { type: "string", description: "Keywords or concept to search in workspace knowledge" },
        },
        required: ["query"],
        additionalProperties: false,
      }),
      execute: async ({ query }) => {
        if (!isToolAllowed("memory")) {
          return { matches: [], error: "Tool memory is not permitted in this run mode." }
        }
        try {
          const repo = ctx.knowledgeRepo ?? supabaseKnowledgeRepo(ctx.admin)
          const rows = await repo.listDocs(ctx.workspaceId, { limit: 25 })
          const activeRows = rows.filter(
            (row) => (row.status as string) !== "archived" && row.status !== "superseded",
          )
          const tokens = tokenizeQuery(typeof query === "string" ? query : "")
          const scored = activeRows
            .map((doc) => ({ doc, score: scoreDocMatch(doc, tokens) }))
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map(({ doc }) => ({
              docId: doc.doc_id,
              title: doc.title,
              description: doc.description,
              type: doc.type,
              trustTier: doc.trust_tier,
              body: (doc.body ?? "").slice(0, 1200),
            }))

          return { matches: scored }
        } catch {
          return { matches: [] }
        }
      },
    }),

    flag_knowledge: tool({
      description:
        "Flag missing, wrong, or stale workspace knowledge for human review.",
      inputSchema: jsonSchema<{
        kind: "missing" | "wrong" | "stale"
        ref?: string
        suggestedFix?: string
        evidence?: string
      }>({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["missing", "wrong", "stale"] },
          ref: { type: "string", description: "Concept or document reference" },
          suggestedFix: { type: "string", description: "Proposed replacement or addition" },
          evidence: { type: "string", description: "Supporting observation or quote" },
        },
        required: ["kind"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        if (!isToolAllowed("flag_knowledge")) {
          return { flagged: false, error: "Tool flag_knowledge is not permitted in this run mode." }
        }
        try {
          const res = await flagCaller(ctx.admin, {
            workspaceId: ctx.workspaceId,
            ownerId: ctx.ownerId,
            payload: input,
            runId: ctx.runId,
          })
          if (res && typeof res === "object" && "ok" in res && (res as { ok?: boolean }).ok === false) {
            return {
              flagged: false,
              error: (res as { error?: string }).error ?? "invalid_flag",
            }
          }
          return { flagged: true }
        } catch (err) {
          return {
            flagged: false,
            error: err instanceof Error ? err.message : "flag_failed",
          }
        }
      },
    }),

    write_deliverable: tool({
      description:
        "Record a structured Markdown deliverable artifact for this run.",
      inputSchema: jsonSchema<{ title: string; markdown: string }>({
        type: "object",
        properties: {
          title: { type: "string", description: "Deliverable title (1-140 chars)" },
          markdown: { type: "string", description: "Deliverable Markdown body (1-8000 chars)" },
        },
        required: ["title", "markdown"],
        additionalProperties: false,
      }),
      execute: async ({ title, markdown }) => {
        if (!isToolAllowed("write_deliverable")) {
          return { saved: false, error: "Tool write_deliverable is not permitted in this run mode." }
        }
        const cleanTitle = typeof title === "string" ? title.trim() : ""
        const cleanMarkdown = typeof markdown === "string" ? markdown.trim() : ""
        if (!cleanTitle || cleanTitle.length > 140) {
          return { saved: false, error: "title must be between 1 and 140 characters" }
        }
        if (!cleanMarkdown || cleanMarkdown.length > 8000) {
          return { saved: false, error: "markdown must be between 1 and 8000 characters" }
        }
        try {
          await writeEvent(EVENT.deliverable, { title: cleanTitle, markdown: cleanMarkdown })
          ctx.onDeliverable?.({ title: cleanTitle, markdown: cleanMarkdown })
          return { saved: true, title: cleanTitle }
        } catch (err) {
          return {
            saved: false,
            error: err instanceof Error ? err.message : "deliverable_save_failed",
          }
        }
      },
    }),
  }

  const permitted: ToolSet = {}
  for (const [name, def] of Object.entries(candidates)) {
    if (isToolAllowed(name)) {
      permitted[name] = def
    }
  }
  return permitted
}
