import { NextResponse } from "next/server"
import { getRun, type ConversationEvent, type ConversationRun } from "@/lib/conversations"
import {
  assistantContext,
  getAssistantConversation,
  listAssistantMessages,
} from "@/lib/assistant-store"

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
      const allMsgs = await listAssistantMessages(ctx, conversationId, 250).catch(() => [])
      const rows = allMsgs.filter((m) => String(m.meta?.runId ?? "") === runId)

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
        const startedAt = userRow?.createdAt ?? assistantRow?.createdAt ?? new Date().toISOString()
        const completedAt = assistantRow?.createdAt ?? startedAt
        const emptyReply = assistantRow ? !String(assistantRow.content ?? "").trim() : true
        const agentName = assistantRow?.agent || userRow?.agent || conv.agent || "chief"
        const fallbackRun: ConversationRun = {
          id: runId,
          conversationId,
          agent: agentName,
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
            agent: agentName,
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
                  agent: agentName,
                  runId,
                  summary: `${agentName} replied`,
                },
              ]
            : []),
        ]

        return NextResponse.json({
          run: fallbackRun,
          conversation: {
            id: conv.id,
            title: conv.title,
            agent: agentName,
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
