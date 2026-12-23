import { NextResponse } from "next/server"
import { adminClient } from "@/lib/tenancy"
import { githubIndex } from "@/lib/github-index-server"
import { requireKnowledgeSession } from "../../_auth"

export const dynamic = "force-dynamic"
export const maxDuration = 120

async function handle(action: "read" | "start" | "continue") {
  const auth = await requireKnowledgeSession()
  if (!auth.ok) return auth.response
  try {
    const result = await githubIndex(adminClient(), {
      workspaceId: auth.ctx.workspaceId, ownerId: auth.ctx.userId,
    }, action)
    return NextResponse.json(result, { status: result.ok ? 200 : "forbidden" in result ? 403 : 409 })
  } catch {
    return NextResponse.json({ ok: false, error: "Could not access GitHub sync progress. Try again." }, { status: 500 })
  }
}

export function GET() {
  return handle("read")
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return NextResponse.json({ ok: false, error: "Invalid origin." }, { status: 403 })
  }
  const body = await request.json().catch(() => null)
  return handle(body?.start === true ? "start" : "continue")
}
