import { assistantContext, isUuid } from "@/lib/assistant-store"
import { handleLearning } from "@/lib/run-learning"

async function review(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return new Response(null, { status: 404 })
  return handleLearning(request, await assistantContext(), id, "chat")
}

export { review as GET, review as POST }
