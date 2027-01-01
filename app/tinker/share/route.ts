import { tinkerAccess } from "@/lib/tinker/access"
import { manageTinkerShare } from "@/lib/tinker/share"

export async function POST(request: Request) {
  try {
    const access = await tinkerAccess(request, true)
    if (access instanceof Response) return access
    return await manageTinkerShare(access.ctx.workspaceId, access.ctx.userId, access.body, new URL(request.url).origin)
  } catch {
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } })
  }
}
