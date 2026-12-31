import { tokenExchange, oauthConfig, oauthUnavailable } from "@/lib/mcp-report-oauth"
export const dynamic = "force-dynamic"
export function POST(request: Request) {
  const c = oauthConfig(new URL(request.url).origin)
  return c ? tokenExchange(request, c) : oauthUnavailable()
}
