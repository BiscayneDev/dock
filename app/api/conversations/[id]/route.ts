import { NextResponse } from "next/server"
import { deleteConversation, updateConversation } from "@/lib/conversations"
import {
  assistantContext,
  deleteAssistantConversation,
  getAssistantConversation,
  projectInWorkspace,
  updateAssistantConversation,
} from "@/lib/assistant-store"
import { hasBoundArtifact } from "@/lib/artifact-store"
import { ConversationCountUnavailable, detailForUser } from "@/lib/assistant-api"

export const dynamic = "force-dynamic"

interface Context {
  params: Promise<{ id: string }>
}

export async function GET(_: Request, context: Context) {
  const { id } = await context.params
  try {
    const detail = await detailForUser(await assistantContext(), id)
    if (!detail) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
    }
    return NextResponse.json(detail)
  } catch (error) {
    if (error instanceof ConversationCountUnavailable) {
      return NextResponse.json({ error: error.message }, { status: 503 })
    }
    throw error
  }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const { id } = await context.params
    const body = (await request.json()) as {
      title?: string
      status?: "active" | "completed" | "failed" | "paused"
      agent?: string
      project?: string
      /** Assistant chats only: attach to a project, or null for "No project". */
      projectId?: string | null
      taskId?: string
    }
    const ctx = await assistantContext()
    const row = ctx ? await getAssistantConversation(ctx, id) : null
    if (ctx && row) {
      let projectId: string | null | undefined = undefined
      if (body.projectId !== undefined) {
        if (body.projectId === null) {
          projectId = null
        } else {
          const project = await projectInWorkspace(ctx, body.projectId)
          if (!project) return NextResponse.json({ error: "Project not found" }, { status: 400 })
          projectId = project.id
        }
      }
      if (projectId !== undefined && projectId !== row.projectId && await hasBoundArtifact(ctx, id, row.projectId)) {
        return NextResponse.json(
          { error: "Saved versions belong to this project. Start a new conversation in the destination project." },
          { status: 409 },
        )
      }
      if (projectId !== undefined && projectId !== row.projectId) {
        // Keep the original project available for pending result delivery.
        // Match the source so a previously moved thread can still move back.
        const active = ctx.supabase.from("project_briefs").select("id")
          .eq("workspace_id", ctx.workspaceId).eq("owner_id", ctx.userId)
          .eq("conversation_id", id).in("state", ["approved", "running"]).limit(1)
        const { data, error } = await (row.projectId ? active.eq("project_id", row.projectId) : active.is("project_id", null))
        if (error) return NextResponse.json({ error: "Could not check active work. Try again." }, { status: 503 })
        if (data?.length) {
          return NextResponse.json({ error: "Wait for active work to return to this conversation before moving it." }, { status: 409 })
        }
      }
      const updated = await updateAssistantConversation(ctx, id, { title: body.title, projectId })
      if (!updated) return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
      return NextResponse.json(await detailForUser(ctx, id))
    }
    if (ctx && !ctx.isOwner) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
    }
    if (body.projectId !== undefined) {
      return NextResponse.json(
        { error: "Older chats stay under No project. Start a new chat in the project." },
        { status: 400 },
      )
    }
    const updated = await updateConversation(id, body)
    if (!updated) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
    }
    return NextResponse.json(updated)
  } catch (error) {
    if (error instanceof ConversationCountUnavailable) {
      return NextResponse.json({ error: "Conversation updated. Reload to see the latest messages." }, { status: 503 })
    }
    return NextResponse.json({ error: "Failed to update conversation" }, { status: 400 })
  }
}

export async function DELETE(_: Request, context: Context) {
  const { id } = await context.params
  const ctx = await assistantContext()
  if (ctx && (await deleteAssistantConversation(ctx, id))) {
    if (ctx.isOwner) {
      await deleteConversation(id).catch(() => null)
    }
    return NextResponse.json({ ok: true })
  }
  if (ctx && !ctx.isOwner) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
  }
  const deleted = await deleteConversation(id)
  if (!deleted) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 })
  }
  return NextResponse.json({ ok: true })
}
