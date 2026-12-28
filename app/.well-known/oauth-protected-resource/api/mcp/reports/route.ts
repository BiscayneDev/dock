import { oauthConfig, oauthJson, oauthUnavailable, resourceMetadata } from "@/lib/mcp-report-oauth"
export const dynamic = "force-dynamic"
export function GET(request: Request) {
  const c = oauthConfig(new URL(request.url).origin)
  return c ? oauthJson(resourceMetadata(c)) : oauthUnavailable()
}
