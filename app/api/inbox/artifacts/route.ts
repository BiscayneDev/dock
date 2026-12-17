import { assistantContext } from "@/lib/assistant-store"
import { recent } from "@/lib/artifact-store"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return new Response(null, { status: 401 })
  return Response.json(await recent(ctx), { headers: { "Cache-Control": "private, no-store" } })
}
