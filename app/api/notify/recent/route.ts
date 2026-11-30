import { NextResponse } from "next/server"
import { recentNotifications } from "@/lib/notificationEmitter"
import { assistantContext } from "@/lib/assistant-store"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()
  if (ctx && !ctx.isOwner) {
    return NextResponse.json({ notifications: [] })
  }
  return NextResponse.json({ notifications: recentNotifications })
}
