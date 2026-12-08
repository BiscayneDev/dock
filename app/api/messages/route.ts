import { NextResponse } from "next/server"
import { randomUUID } from "crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { appendEvent, appendMessage, ensureTaskConversation, listAllEvents } from "@/lib/conversations"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient, agentTokenWorkspace } from "@/lib/tenancy"
import {
  MAX_MESSAGES,
  compareMessages,
  deleteAll,
  insertMessage,
  listMessages,
  markRead,
  type AgentMessage,
} from "@/lib/agent-messages-store"

/**
 * The workspace the stream belongs to. Browser session first; otherwise the single-workspace
 * binding that DOCK_AGENT_TOKEN machine clients and internal server-side posts (task activation)
 * use. Null means "no workspace known" -> the JSON file fallback applies. Multi-workspace
 * deployments fail closed ("forbidden") rather than binding to the first workspace.
 */
async function resolveStream(): Promise<{ admin: SupabaseClient | null; workspaceId: string | null }> {
  const ctx = await assistantContext()
  if (ctx) {
    try {
      return { admin: adminClient(), workspaceId: ctx.workspaceId }
    } catch {
      return { admin: null, workspaceId: null }
    }
  }

  try {
    const tokenWs = await agentTokenWorkspace()
    if (tokenWs !== "forbidden") {
      return { admin: adminClient(), workspaceId: tokenWs.workspaceId }
    }
  } catch {
    // no Supabase env -> file fallback
  }
  return { admin: null, workspaceId: null }
}

function eventTypeToMessageType(type: string): AgentMessage["type"] {
  if (type === "delegation") return "delegation"
  if (type === "question") return "question"
  if (type === "alert") return "alert"
  if (type === "handoff") return "handoff"
  return "report"
}

function parseAgentMessage(summary: string, data?: Record<string, unknown>): { from: string; to: string; content: string } {
  const from = typeof data?.from === "string" ? data.from : "unknown"
  const to = typeof data?.to === "string" ? data.to : "unknown"
  const contentFromData = typeof data?.content === "string" ? data.content : ""
  if (contentFromData) return { from, to, content: contentFromData }

  const marker = ": "
  const idx = summary.indexOf(marker)
  const content = idx >= 0 ? summary.slice(idx + marker.length) : summary
  return { from, to, content }
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const agent = url.searchParams.get("agent")
  const canonical = url.searchParams.get("canonical")
  const limitParam = url.searchParams.get("limit")
  const limit = limitParam ? Math.min(Math.max(1, parseInt(limitParam, 10) || 50), 200) : 50

  if (canonical === "1") {
    const events = await listAllEvents(limit * 4)
    let messages = events
      .filter((event) => event.type === "message.agent")
      .map((event) => {
        const data = (event.data ?? {}) as Record<string, unknown>
        const parsed = parseAgentMessage(event.summary, data)
        return {
          id: event.id,
          from: parsed.from,
          to: parsed.to,
          content: parsed.content,
          type: eventTypeToMessageType(typeof data.type === "string" ? data.type : "report"),
          taskId: typeof data.taskId === "string" ? data.taskId : undefined,
          taskTitle: typeof data.taskTitle === "string" ? data.taskTitle : undefined,
          timestamp: event.timestamp,
          read: true,
        } satisfies AgentMessage
      })

    if (agent) {
      messages = messages.filter((message) => message.from === agent || message.to === agent)
    }

    return NextResponse.json(messages.slice(0, limit))
  }

  const { admin, workspaceId } = await resolveStream()
  let messages = await listMessages(admin, workspaceId, MAX_MESSAGES)
  if (agent) {
    messages = messages.filter((m) => m.from === agent || m.to === agent)
  }

  const sorted = messages.sort(compareMessages).slice(0, limit)

  return NextResponse.json(sorted)
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<AgentMessage>

    if (!body.from || !body.to || !body.content) {
      return NextResponse.json(
        { error: "from, to, and content are required" },
        { status: 400 }
      )
    }

    const msg: AgentMessage = {
      id: body.id ?? randomUUID(),
      from: body.from,
      to: body.to,
      content: body.content,
      type: body.type ?? "report",
      taskId: body.taskId,
      taskTitle: body.taskTitle,
      timestamp: body.timestamp ?? new Date().toISOString(),
      read: false,
    }

    const { admin, workspaceId } = await resolveStream()
    const stored = await insertMessage(admin, workspaceId, msg)

    if (stored.taskId && stored.taskTitle) {
      const conversation = await ensureTaskConversation({
        taskId: stored.taskId,
        title: stored.taskTitle,
        agent: stored.to,
      })
      await appendMessage(conversation.id, {
        id: stored.id,
        role: "agent",
        text: `${stored.from} → ${stored.to}: ${stored.content}`,
        agent: stored.to,
        timestamp: new Date(stored.timestamp).getTime(),
      })
      await appendEvent(conversation.id, {
        type: "message.agent",
        agent: stored.to,
        summary: `${stored.from} → ${stored.to}: ${stored.content}`,
        timestamp: stored.timestamp,
        data: {
          from: stored.from,
          to: stored.to,
          content: stored.content,
          type: stored.type,
          taskId: stored.taskId,
          taskTitle: stored.taskTitle,
        },
      })
    }

    return NextResponse.json(stored, { status: 201 })
  } catch {
    return NextResponse.json({ error: "Failed to send message" }, { status: 500 })
  }
}

/** Mark one message read: { id }. */
export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as { id?: unknown }
    const id = typeof body.id === "string" ? body.id : ""
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 })

    const { admin, workspaceId } = await resolveStream()
    const updated = await markRead(admin, workspaceId, id)
    if (!updated) return NextResponse.json({ error: "Message not found" }, { status: 404 })
    return NextResponse.json(updated)
  } catch {
    return NextResponse.json({ error: "Failed to update message" }, { status: 500 })
  }
}

/** Clear the whole stream for the caller's workspace. */
export async function DELETE() {
  try {
    const { admin, workspaceId } = await resolveStream()
    await deleteAll(admin, workspaceId)
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: "Failed to clear messages" }, { status: 500 })
  }
}
