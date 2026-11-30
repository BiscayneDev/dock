import { notificationEmitter } from "@/lib/notificationEmitter"
import type { NotificationPayload } from "@/lib/notificationEmitter"
import { assistantContext } from "@/lib/assistant-store"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()

  // Vercel serverless or non-owner beta workspace: close cleanly without subscribing to shared owner emitter
  if (process.env.VERCEL || (ctx && !ctx.isOwner)) {
    const body = ": no-shared-sse\n\n"
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "close",
      },
    })
  }

  let cleanup: (() => void) | null = null

  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()

      const send = (payload: NotificationPayload) => {
        try {
          const data = `data: ${JSON.stringify(payload)}\n\n`
          controller.enqueue(encoder.encode(data))
        } catch {
          // Client disconnected
        }
      }

      controller.enqueue(encoder.encode(": connected\n\n"))
      notificationEmitter.on("notification", send)

      cleanup = () => {
        notificationEmitter.off("notification", send)
      }
    },
    cancel() {
      if (cleanup) cleanup()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
