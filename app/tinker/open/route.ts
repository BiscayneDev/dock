import { NextResponse } from "next/server"
import { publisherContext } from "@/lib/tinker/access"

// A run can outlive the conversation that commissioned it. Never guess which
// board to change or copy a build to an unrelated thread.
export async function GET(request: Request) {
  const url = new URL(request.url)
  const build = url.searchParams.get("build")
  const ctx = await publisherContext()
  if (ctx && build && /^[a-f0-9-]{36}$/.test(build)) {
    const { data } = await ctx.supabase.from("messages")
      .select("conversation_id,conversations!inner(workspace_id)")
      .eq("conversations.workspace_id", ctx.workspaceId)
      .eq("meta->>kind", "tinker")
      .eq("meta->>experiment", build)
      .limit(1).maybeSingle()
    if (data) {
      const dest = new URL("/assistant", url)
      dest.searchParams.set("id", data.conversation_id)
      dest.searchParams.set("build", build)
      return NextResponse.redirect(dest)
    }
  }
  return NextResponse.redirect(new URL("/assistant?missingBuild=1", url))
}
