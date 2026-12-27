import { readResearch } from "./chief-sources.ts"
import { turnKey, turnProposal } from "./chief-turn.ts"
import { listConversations, getConversation, summarize, type ConversationRecord, type ConversationSummary } from "@/lib/conversations"
import {
  listAssistantConversations,
  getAssistantConversation,
  listAssistantMessages,
  type AssistantContext,
  type AssistantMessage,
  type AssistantConversation,
} from "@/lib/assistant-store"

// Response shapes for /api/conversations. Supabase conversations (the assistant's chats) are workspace-scoped
// via RLS. Single-owner file-store records (`data/conversations/`) are merged ONLY for the instance owner
// (or local unauthenticated dev) so beta invitees never see owner threads.

export interface ApiConversationSummary extends ConversationSummary {
  projectId: string | null
  projectName: string | null
  /** False for older file-based chats (they stay under "No project" and cannot be moved). */
  editable: boolean
}

export function draftScope(ctx: AssistantContext, row: AssistantConversation) {
  if (!row.owned) return
  return {userId:ctx.userId,workspaceId:ctx.workspaceId,projectId:row.projectId,
    conversationId:row.id,agent:row.agent,mode:"hosted" as const}
}

function scopedMetadata(ctx: AssistantContext, row: AssistantConversation, message: AssistantMessage, turns: Map<string,AssistantMessage>) {
  const {research, researchBinding, ...meta} = message.meta
  if (!row.owned || message.role !== "assistant" || !research || meta.projectId !== row.projectId) return meta
  const receipt = readResearch(research,message.id,message.content)
  if (!receipt) return meta
  const request = turns.get(receipt.requestId)
  if (!request || request.role !== "user" || request.agent !== message.agent ||
      request.meta.turnOwner !== ctx.userId || request.meta.projectId !== row.projectId ||
      researchBinding !== turnKey("response","research-v1",ctx.workspaceId,ctx.userId,row.id,row.projectId,
        message.agent,message.content,JSON.stringify(receipt))) return meta
  return {...meta,research:receipt}
}

export interface ApiConversationDetail extends ApiConversationSummary {
  draftScope?: ReturnType<typeof draftScope>
  messages: Array<{
    id: string
    role: "user" | "assistant" | "agent"
    text: string
    agent: string
    timestamp: number
    runId?: string
    meta?: Record<string, unknown>
  }>
  runs: ConversationRecord["runs"]
  events: ConversationRecord["events"]
}

function fromSupabase(
  c: AssistantConversation,
  file: ConversationSummary | undefined,
  messageCount: number,
): ApiConversationSummary {
  return {
    id: c.id,
    title: c.title,
    agent: c.agent,
    status: file?.status ?? "active",
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    lastMessageAt: c.updatedAt,
    latestPreview: c.preview,
    project: c.projectName ?? undefined,
    projectId: c.projectId,
    projectName: c.projectName,
    editable: true,
    messageCount,
    runCount: file?.runCount ?? 0,
  }
}

function fromFile(s: ConversationSummary): ApiConversationSummary {
  return { ...s, projectId: null, projectName: null, editable: false }
}

export async function listForUser(
  ctx: AssistantContext | null,
  query?: string,
): Promise<ApiConversationSummary[]> {
  const allowFileFallback = !ctx || ctx.isOwner
  const fileList = allowFileFallback ? await listConversations(query) : []
  const fileById = new Map(fileList.map((s) => [s.id, s]))
  if (!ctx) return fileList.map(fromFile)

  const rows = await listAssistantConversations(ctx)
  const supabaseIds = new Set(rows.map((r) => r.id))
  const counts = new Map<string, number>()
  if (rows.length > 0) {
    const { data } = await ctx.supabase
      .from("messages")
      .select("conversation_id")
      .in("conversation_id", rows.map((r) => r.id))
    for (const m of data ?? []) {
      counts.set(m.conversation_id as string, (counts.get(m.conversation_id as string) ?? 0) + 1)
    }
  }
  const own = rows.map((r) => fromSupabase(r, fileById.get(r.id), counts.get(r.id) ?? 0))
  const legacy = allowFileFallback
    ? fileList.filter((s) => !supabaseIds.has(s.id)).map(fromFile)
    : []
  const normalized = query?.trim().toLowerCase()
  const all = [...own, ...legacy]
  return normalized
    ? all.filter((c) =>
        [c.title, c.agent, c.latestPreview, c.projectName ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(normalized),
      )
    : all
}

// A browser may reconnect after staging, before the streamed answer was saved.
// Project the actual pending row into the original turn. GET does not write a
// message, repair a ledger, queue work or rerun the model.
async function withRecoveredBriefs(
  ctx: AssistantContext, thread: AssistantConversation, messages: AssistantMessage[],
): Promise<AssistantMessage[]> {
  if (ctx.role !== "owner") return messages
  const answered = new Set(messages.filter(m => m.role === "assistant").map(m => m.id))
  const missing = new Map<string, string>()
  for (const m of messages) {
    if (m.role !== "user" || !m.meta.mayPropose || m.meta.turnOwner !== ctx.userId ||
        m.meta.projectId !== thread.projectId) continue
    if (!answered.has(turnKey("response", m.id))) missing.set(m.id, turnProposal(ctx, thread.id, thread.projectId, m.id))
  }
  if (!missing.size) return messages
  const receipts = ctx.supabase.from("project_briefs").select("id,state")
    .eq("workspace_id", ctx.workspaceId).eq("owner_id", ctx.userId).eq("conversation_id", thread.id)
    .in("id", [...missing.values()])
  const { data, error } = await (thread.projectId ? receipts.eq("project_id", thread.projectId) : receipts.is("project_id", null))
  if (error) throw new Error("Could not check proposals. Reload the conversation.")
  const found = new Map((data ?? []).map(row => [row.id, row.state]))
  return messages.flatMap(m => {
    const id = missing.get(m.id)
    if (!id || !found.has(id)) return [m]
    return [m, {
      id: turnKey("response", m.id), role: "assistant" as const, agent: m.agent, createdAt: m.createdAt,
      content: found.get(id) === "proposed" ? "Recovered a pending proposal. Review it before work starts."
        : "This proposal was already decided. Check its current status in Work.",
      meta: { briefIds: [id], recovered: true, projectId: thread.projectId },
    }]
  })
}

export class ConversationCountUnavailable extends Error {}

export async function detailForUser(
  ctx: AssistantContext | null,
  id: string,
): Promise<ApiConversationDetail | null> {
  const allowFileFallback = !ctx || ctx.isOwner
  const file = allowFileFallback ? await getConversation(id) : null
  if (ctx) {
    const row = await getAssistantConversation(ctx, id)
    if (row) {
      // A thread can outlive the sidebar window. Count stored messages at
      // query time, independently of the display window and recovered turns.
      const [messages, { count, error }] = await Promise.all([
        listAssistantMessages(ctx, row.id),
        ctx.supabase.from("messages").select("id", { count: "exact", head: true }).eq("conversation_id", row.id),
      ])
      if (error || count === null || !Number.isSafeInteger(count) || count < 0) {
        throw new ConversationCountUnavailable("Could not count messages. Reload the conversation.")
      }
      const turns = new Map(messages.map(m => [m.id, m]))
      return {
        ...fromSupabase(row, file ? summarize(file) : undefined, count),
        draftScope: draftScope(ctx,row),
        messages: (await withRecoveredBriefs(ctx, row, messages)).map((m) => ({
          id: m.id,
          role: m.role,
          text: m.content,
          agent: m.agent,
          timestamp: Date.parse(m.createdAt),
          runId: typeof m.meta.runId === "string" ? m.meta.runId : undefined,
          meta: scopedMetadata(ctx,row,m,turns),
        })),
        runs: file?.runs ?? [],
        events: file?.events ?? [],
      }
    }
    if (!allowFileFallback) return null
  }
  if (!file) return null
  return {
    ...fromFile(summarize(file)),
    messages: file.messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      agent: m.agent,
      timestamp: m.timestamp,
      runId: m.runId,
    })),
    runs: file.runs,
    events: file.events,
  }
}
