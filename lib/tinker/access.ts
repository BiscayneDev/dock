import { createHash } from "node:crypto"
import { assistantContext, getAssistantConversation, type AssistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { loadRoster } from "@/lib/briefs-store"
import { pickChief } from "@/lib/briefs"

export async function publisherContext(){
  const ctx=await assistantContext()
  if(!ctx || process.env.DOCK_TINKER_QUEUE!=="1" || ctx.workspaceId!==process.env.DOCK_TINKER_WORKSPACE)return null
  const {data}=await adminClient().from("workspaces").select("owner_id").eq("id",ctx.workspaceId).single()
  return data?.owner_id===ctx.userId ? ctx : null
}

// Standalone boards have no conversation. Keep them in a separate owner namespace.
export function standaloneScope(ctx:AssistantContext){
  return createHash("sha256").update(JSON.stringify([
    "tinker:standalone:v1",ctx.workspaceId,ctx.userId,
  ])).digest("hex")
}

// A cache partition and stale-client check only. Authorize again on every request.
// Match the owner-only draftScope exposed by the Chief conversation detail.
export async function canvasBinding(ctx:AssistantContext,id:string){
  const conversation=await getAssistantConversation(ctx,id)
  if(!conversation?.owned || conversation.id!==id)return null
  const scope=createHash("sha256").update(JSON.stringify([
    "tinker:v1",ctx.workspaceId,ctx.userId,conversation.id,conversation.projectId,
  ])).digest("hex")
  return {conversation,scope}
}

// Home calls both weekly endpoints without canvas headers. A partial binding
// must never fall through to that path. Use the checked context for the read.
export async function weeklyReadContext(request:Request, home:typeof assistantContext){
  const id=request.headers.get("X-Tinker-Thread")
  const scope=request.headers.get("X-Tinker-Scope")
  if(id===null && scope===null)return home()
  if(!id || id.length>200 || !scope)return null
  const ctx=await publisherContext()
  return ctx && (await canvasBinding(ctx,id))?.scope===scope ? ctx : null
}

export async function tinkerAccess(request:Request, requireThread=false){
  if(request.headers.get("x-tinker")!=="1" || request.headers.get("origin")!==new URL(request.url).origin)
    return new Response(null,{status:403})
  const ctx=await publisherContext()
  if(!ctx)return new Response(null,{status:401})
  const raw=await request.text()
  if(raw.length>95000)return new Response(null,{status:413})
  const body=await new Response(raw).json().catch(()=>null)
  if(!body || typeof body!=="object")return new Response(null,{status:400})
  const id=body.conversationId
  if((requireThread || id!==undefined) && (typeof id!=="string" || !id || id.length>200))
    return new Response(null,{status:400})
  const binding=id ? await canvasBinding(ctx,id) : null
  if(id && (!binding || body.scope!==binding.scope))return new Response(null,{status:403})
  const conversation=binding?.conversation ?? null
  const roster=await loadRoster(ctx.supabase,ctx.workspaceId)
  const agent=body.agent ? roster.find(a=>a.key===body.agent) : pickChief(roster)
  if(!agent)return new Response("Choose a workspace agent.",{status:400})
  return {ctx,body,agent,conversation,id,roster}
}
