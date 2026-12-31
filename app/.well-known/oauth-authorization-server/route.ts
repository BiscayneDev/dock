import { oauthConfig, oauthJson, oauthUnavailable, issuerMetadata } from "@/lib/mcp-report-oauth"
export const dynamic = "force-dynamic"
export function GET(request: Request) {
  const c = oauthConfig(new URL(request.url).origin)
  return c ? oauthJson(issuerMetadata(c)) : oauthUnavailable()
}
