import { NextResponse } from "next/server"
import { getRun, type ConversationEvent, type ConversationRun } from "@/lib/conversations"
import { assistantContext, getAssistantConversation } from "@/lib/assistant-store"

interface Context {
  params: Promise<{ id: string; runId: string }>
}

export async function GET(_: Request, context: Context) {
  const { id: conversationId, runId } = await context.params

  // 1. Check Supabase workspace-scoped `/assistant` messages first (works on Vercel serverless & multi-tenant)
  const ctx = await assistantContext().catch(() => null)
  if (ctx) {
    const conv = await getAssistantConversation(ctx, conversationId).catch(() => null)
    if (conv) {
      const { data: msgRows } = await ctx.supabase
        .from("messages")
        .select("id, role, agent_id, content, meta, created_at")
        .eq("conversation_id", conversationId)
        .eq("workspace_id", ctx.workspaceId)
        .contains("meta", { runId })
        .order("created_at", { ascending: true })

      const rows = (msgRows ?? []) as Array<{
        id: string
        role: string
        content: string
        meta: Record<string, unknown> | null
        created_at: string
      }>

      if (rows.length > 0) {
        const assistantRow = [...rows].reverse().find((r) => r.role === "assistant")
        const userRow = rows.find((r) => r.role === "user")
        const storedTrace = (assistantRow?.meta?.trace ?? null) as {
          run?: ConversationRun
          events?: ConversationEvent[]
        } | null

        if (storedTrace?.run && Array.isArray(storedTrace.events)) {
          return NextResponse.json({
            run: storedTrace.run,
            conversation: {
              id: conv.id,
              title: conv.title,
              agent: storedTrace.run.agent,
            },
            events: storedTrace.events,
            messages: [],
          })
        }

        // Graceful fallback for historical messages created before `meta.trace` existed
        const startedAt = userRow?.created_at ?? assistantRow?.created_at ?? new Date().toISOString()
        const completedAt = assistantRow?.created_at ?? startedAt
        const emptyReply = assistantRow ? !String(assistantRow.content ?? "").trim() : true
        const fallbackRun: ConversationRun = {
          id: runId,
          conversationId,
          agent: "chief",
          runtime: "inference:shipyard/auto",
          status: emptyReply ? "failed" : "completed",
          startedAt,
          completedAt,
          ...(emptyReply
            ? { error: "Upstream model returned no content before this fix — click Regenerate to re-run." }
            : {}),
        }
        const fallbackEvents: ConversationEvent[] = [
          {
            id: `${runId}-u`,
            conversationId,
            type: "message.user",
            timestamp: startedAt,
            agent: "chief",
            runId,
            summary: "User sent message",
          },
          ...(assistantRow && !emptyReply
            ? [
                {
                  id: `${runId}-a`,
                  conversationId,
                  type: "message.assistant" as const,
                  timestamp: completedAt,
                  agent: "chief",
                  runId,
                  summary: "Chief replied",
                },
              ]
            : []),
        ]

        return NextResponse.json({
          run: fallbackRun,
          conversation: {
            id: conv.id,
            title: conv.title,
            agent: "chief",
          },
          events: fallbackEvents,
          messages: [],
        })
      }
    }
  }

  // 2. Local dev file-backed conversation fallback
  const payload = await getRun(conversationId, runId)
  if (!payload) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 })
  }
  const events = payload.conversation.events.filter((event) => event.runId === runId)
  const messages = payload.conversation.messages.filter((message) => message.runId === runId)
  return NextResponse.json({
    run: payload.run,
    conversation: {
      id: payload.conversation.id,
      title: payload.conversation.title,
      agent: payload.conversation.agent,
      taskId: payload.conversation.taskId,
    },
    events,
    messages,
  })
}
