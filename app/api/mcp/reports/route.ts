import { authenticateOAuthReport, boundedText, challenge, oauthConfig, oauthUnavailable } from "@/lib/mcp-report-oauth"
import { adminClient } from "@/lib/tenancy"
import { reportExternalPr } from "@/lib/external-report-store"
import { initializeResult, methodNotFound, parseRpcBody, rpcError, rpcResult, toolsFor, toolText, toolError } from "@/lib/mcp-protocol"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const response = (body: string, status = 200) => new Response(body, {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
})

export async function POST(request: Request) {
  const c = oauthConfig(new URL(request.url).origin)
  if (!c) return oauthUnavailable()
  const origin = request.headers.get("origin")
  if (origin && ![c.origin, "https://chatgpt.com", "https://claude.ai"].includes(origin)) return response('{"error":"forbidden"}', 403)
  const admin = adminClient()
  const token = await authenticateOAuthReport(request, c, admin)
  if (!token) return challenge(c)
  let body: unknown
  try {
    // Reports are small. Reject oversized payloads before tool dispatch.
    const text = await boundedText(request, 16384)
    if (text === null) return response('{"error":"too_large"}', 413)
    body = JSON.parse(text)
  } catch { return response(rpcError(null,{ code:-32700,message:"Parse error" })) }
  const parsed = parseRpcBody(body)
  if (!parsed.ok) return response(rpcError(parsed.id, parsed.error))
  const { id, method, params } = parsed
  if (id === null && method.startsWith("notifications/")) return new Response(null,{status:202})
  if (typeof id !== "string" && typeof id !== "number") return response(rpcError(null,{code:-32600,message:"Invalid Request"}))
  if (method === "initialize") return response(rpcResult(id, {
    ...initializeResult(), instructions: "Report an existing GitHub pull request to Dock Work. Ask the owner for the project ID. Reports are unverified and visible to workspace members. Do not submit private details without permission.",
  }))
  if (method === "ping") return response(rpcResult(id,{}))
  if (method === "tools/list") return response(rpcResult(id,{tools:toolsFor(["report"]).map(tool=>({
    ...tool, annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    securitySchemes:[{type:"oauth2",scopes:["report"]}],
  }))}))
  if (method === "tools/call") {
    if (params.name !== "dock_report_pr") return response(rpcResult(id,toolError("Report-only client")))
    try { return response(rpcResult(id,toolText(await reportExternalPr(admin,token,params.arguments)))) }
    catch (error) { return response(rpcResult(id,toolError(error instanceof Error ? error.message : "Report failed"))) }
  }
  return response(rpcError(id,methodNotFound(method)))
}
export function GET(request: Request) {
  return oauthConfig(new URL(request.url).origin)
    ? new Response(null,{status:405,headers:{Allow:"POST","Cache-Control":"no-store"}}) : oauthUnavailable()
}
export const DELETE = GET
