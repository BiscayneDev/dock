import { NextResponse } from "next/server"
import { renderAgentsMarkdown } from "@/lib/agent-onboarding-doc"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function resolveOrigin(request: Request): string {
  const url = new URL(request.url)
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
  if (forwardedHost) {
    return `${forwardedProto || "https"}://${forwardedHost}`
  }
  return url.origin
}

export async function GET(request: Request) {
  const body = renderAgentsMarkdown(resolveOrigin(request))
  return new NextResponse(body, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  })
}
