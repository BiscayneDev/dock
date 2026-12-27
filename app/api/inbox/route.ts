import { BIN, GOG_ACCOUNT } from "@/lib/config"
import { NextResponse } from "next/server"
import { execFile } from "child_process"
import { promisify } from "util"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { resolveWorkspaceGoogleAccessToken, searchGmailMessages } from "@/lib/google-connect-server"
import { toInboxEmails, type InboxEmail } from "@/lib/inbox-email"
import { listAlerts, type AlertRecord } from "@/lib/alerts"
import { listEventsForRuns } from "@/lib/queue"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { DECISION_STATUSES, isDecided } from "@/lib/decisions"
import { withPending } from "@/lib/inbox-pending"
import { queryInbox, type InboxFilter, type InboxItem } from "@/lib/inbox-query"
import {
  decisionFromRow,
  expireDueDecisions,
  listDecisions,
  syncRunDecisions,
  type VerdictRow,
} from "../decisions/store"

const execFileAsync = promisify(execFile)

export interface EmailEntry {
  id: string
  from: string
  fromName: string
  subject: string
  snippet: string
  date: string
}

interface RawMessage {
  id?: string
  from?: string
  subject?: string
  snippet?: string
  date?: string
  internalDate?: string
}

/**
 * Advisory email: the workspace's Google connection first (works on Vercel), then the local
 * gog CLI as a fallback for self-hosted dev. Never decides what the inbox means, and never
 * fails the inbox — any error degrades to an empty list.
 */
async function readAdvisoryEmails(workspaceId: string): Promise<InboxEmail[]> {
  try {
    const auth = await resolveWorkspaceGoogleAccessToken(adminClient(), { workspaceId })
    if (auth) {
      const messages = await searchGmailMessages(auth.accessToken, {
        query: "in:inbox is:unread newer_than:2d",
        maxResults: 8,
      })
      const mapped = toInboxEmails(messages, 5)
      if (mapped.length > 0) return mapped
    }
  } catch {
    // Fall through to the local CLI path.
  }

  if (process.env.VERCEL || process.env.VERCEL_ENV) return []
  try {
    const { stdout } = await execFileAsync(
      BIN.gog,
      [
        "gmail",
        "messages",
        "search",
        "in:inbox is:unread newer_than:2d",
        "--max",
        "8",
        "--json",
        "--account",
        GOG_ACCOUNT,
      ],
      { timeout: 10000 },
    )
    const raw = JSON.parse(stdout) as RawMessage[] | { messages?: RawMessage[] }
    const messages: RawMessage[] = Array.isArray(raw) ? raw : (raw.messages ?? [])
    return toInboxEmails(
      messages.map((message, index) => ({
        id: message.id ?? `local-${index}`,
        from: message.from ?? "",
        subject: message.subject ?? "",
        snippet: message.snippet ?? "",
        date: message.date ?? message.internalDate ?? new Date().toISOString(),
      })),
      5,
    )
  } catch {
    return []
  }
}

function verdictView(row: VerdictRow) {
  return {
    id: row.id,
    decisionId: row.decision_id,
    actorId: row.actor_id,
    verdict: row.verdict,
    status: row.status,
    artifactHash: row.artifact_hash,
    reason: row.reason,
    note: row.note,
    createdAt: row.created_at,
  }
}

// A scope echo binds the second request to the aggregate that missed the ID.
// It grants no access. Both reads use the current authenticated session.
async function historicalDecision(request: Request, params: URLSearchParams) {
  const headers = { "Cache-Control": "private, no-store" }
  const unavailable = () => NextResponse.json({ item: null }, { status: 404, headers })
  const values = params.getAll("historicalDecision")
  const id = readDeepLinkId(values[0])
  if (!id || values.length !== 1 || values[0].toLowerCase() !== id) return unavailable()
  try {
    const ctx = await assistantContext()
    if (ctx?.role !== "owner") return unavailable()
    const historyScope = ctx.workspaceId + ":" + ctx.userId
    if (request.headers.get("X-Dock-Inbox-Scope") !== historyScope) return unavailable()

    // One snapshot. The FK joins decision_id, but the verdict's workspace FK
    // is independent. Keep the outer row even when no verdict matches.
    const { data, error } = await ctx.supabase.from("decisions")
      .select("*, decision_verdicts(*)")
      .eq("id", id).eq("workspace_id", ctx.workspaceId).eq("owner_id", ctx.userId)
      .in("status", DECISION_STATUSES.filter(isDecided))
      .eq("decision_verdicts.workspace_id", ctx.workspaceId)
      .order("created_at", { referencedTable: "decision_verdicts", ascending: true })
      .maybeSingle()
    if (error) throw error
    if (!data) return unavailable()
    const decision = decisionFromRow(data)
    const verdicts = data.decision_verdicts.map(verdictView)
    const { items } = queryInbox({ decisions: [{ ...decision, verdicts }] })
    return NextResponse.json({ item: items[0], historyScope }, { headers })
  } catch {
    return NextResponse.json({ item: null }, { status: 503, headers })
  }
}

function emptyCounts() {
  return { all: 0, "needs-you": 0, running: 0, done: 0 }
}

/**
 * GET /api/inbox — one queue of human decisions, with alerts, runs, briefs and recent messages
 * folded in. Decisions are the primary meaning; email and calendar are advisory sources. The
 * legacy `emails` field stays so existing consumers keep working.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  if (params.has("historicalDecision")) return historicalDecision(request, params)
  const filterParam = params.get("filter") ?? "all"
  const filter: InboxFilter =
    filterParam === "needs-you" || filterParam === "running" || filterParam === "done" ? filterParam : "all"
  const search = params.get("q") ?? ""

  const ctx = await assistantContext()
  if (!ctx) {
    return NextResponse.json({
      emails: [],
      items: [],
      counts: emptyCounts(),
      filter,
      signedIn: false,
      sources: { decisions: false, alerts: false, runs: false, briefs: false, messages: false, email: false },
    })
  }

  const emails = await readAdvisoryEmails(ctx.workspaceId)
  const sources = {
    decisions: false,
    alerts: false,
    runs: false,
    briefs: false,
    messages: false,
    email: emails.length > 0,
  }

  let historyScope: string | undefined
  let decisions: Awaited<ReturnType<typeof listDecisions>> = []
  let alerts: AlertRecord[] = []
  let runs: Record<string, unknown>[] = []
  let briefs: Record<string, unknown>[] = []
  let messages: Record<string, unknown>[] = []

  try {
    const now = Date.now()
    await expireDueDecisions(ctx.supabase, ctx.workspaceId, now)

    const { data: runRows, error: runsError } = await ctx.supabase
      .from("task_runs")
      .select("*")
      .eq("workspace_id", ctx.workspaceId)
      .order("updated_at", { ascending: false })
      .limit(100)
    if (runsError) throw new Error(runsError.message)
    runs = (runRows ?? []) as Record<string, unknown>[]
    sources.runs = true

    const awaiting = runs.filter((r) => r.status === "awaiting_approval").map((r) => String(r.id))
    const events = await listEventsForRuns(ctx.supabase, awaiting)
    const eventsByRun = new Map<string, Array<{ kind: string; data: Record<string, unknown> }>>()
    for (const e of events) {
      const list = eventsByRun.get(e.runId) ?? []
      list.push({ kind: e.kind, data: e.data })
      eventsByRun.set(e.runId, list)
    }
    await syncRunDecisions(
      ctx.supabase,
      ctx.workspaceId,
      ctx.userId,
      runs.map((r) => ({
        id: String(r.id),
        status: String(r.status),
        payload: (r.payload as Record<string, unknown>) ?? {},
      })),
      eventsByRun,
    )
    // Additional history is read-only: do not replay approvals or create decisions
    // for historical runs outside the normal sync window.
    let readDecisions = false
    const [runWindow, decisionWindow] = await Promise.all([
      withPending((runRows ?? []) as Array<Record<string, unknown> & { id: string }>, 100, async () => {
        const { data, error } = await ctx.supabase.from("task_runs").select("*")
          .eq("workspace_id", ctx.workspaceId).eq("status", "awaiting_approval")
          .order("updated_at", { ascending: true }).limit(100)
        if (error) throw error
        return data ?? []
      }),
      listDecisions(ctx.supabase, ctx.workspaceId).then(recent => {
        readDecisions = recent.length < 200
        return withPending(recent, 200, async () => {
          const pending = await listDecisions(ctx.supabase, ctx.workspaceId, { status: "pending" })
          readDecisions = true
          return pending
        })
      }),
    ])
    runs = runWindow.rows
    sources.runs = runWindow.complete
    decisions = decisionWindow.rows
    sources.decisions = decisionWindow.complete
    // A full pending window is incomplete but still a successful read.
    if (readDecisions && ctx.role === "owner") historyScope = ctx.workspaceId + ":" + ctx.userId
  } catch {
    // A failed source must not blank the whole inbox; the other sources still render.
  }

  if (ctx.isOwner) {
    try {
      alerts = await listAlerts()
      sources.alerts = true
    } catch {
      alerts = []
    }
  }

  try {
    const { data, error } = await ctx.supabase
      .from("project_briefs")
      .select("*")
      .eq("workspace_id", ctx.workspaceId)
      .order("created_at", { ascending: false })
      .limit(50)
    if (error) throw new Error(error.message)
    const briefWindow = await withPending((data ?? []) as Array<Record<string, unknown> & { id: string }>, 50, async () => {
      const result = await ctx.supabase.from("project_briefs").select("*")
        .eq("workspace_id", ctx.workspaceId).eq("state", "proposed")
        .order("created_at", { ascending: true }).limit(50)
      if (result.error) throw result.error
      return result.data ?? []
    })
    briefs = briefWindow.rows
    sources.briefs = briefWindow.complete
  } catch {
    briefs = []
  }

  try {
    const { data, error } = await ctx.supabase
      .from("messages")
      .select("id, role, content, agent, conversation_id, meta, created_at")
      .order("created_at", { ascending: false })
      .limit(50)
    if (error) throw new Error(error.message)
    messages = (data ?? []) as Record<string, unknown>[]
    sources.messages = true
  } catch {
    messages = []
  }

  const result = queryInbox({
    decisions: decisions.map((d) => {
      const withVerdicts = d as typeof d & { verdicts?: VerdictRow[] }
      return {
        ...d,
        verdicts: (withVerdicts.verdicts ?? []).map(verdictView),
      }
    }) as never,
    alerts: alerts as never,
    runs: runs as never,
    briefs: briefs as never,
    messages: messages.map((m) => ({
      ...m,
      unread: (m.meta as { unread?: boolean } | null)?.unread === true,
    })) as never,
  }, { filter, search })

  const items: InboxItem[] = result.items
  return NextResponse.json({
    emails,
    items,
    counts: result.counts,
    filter: result.filter,
    signedIn: true,
    historyScope,
    sources,
  })
}
