import { assistantContext, getAssistantConversation } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import { loadRoster } from "@/lib/briefs-store"
import { pickChief } from "@/lib/briefs"

export async function publisherContext(){
  const ctx=await assistantContext()
  if(!ctx || process.env.DOCK_TINKER_QUEUE!=="1" || ctx.workspaceId!==process.env.DOCK_TINKER_WORKSPACE)return null
  const {data}=await adminClient().from("workspaces").select("owner_id").eq("id",ctx.workspaceId).single()
  return data?.owner_id===ctx.userId ? ctx : null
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
  const conversation=id ? await getAssistantConversation(ctx,id) : null
  if(id && !conversation)return new Response(null,{status:404})
  const roster=await loadRoster(ctx.supabase,ctx.workspaceId)
  const agent=body.agent ? roster.find(a=>a.key===body.agent) : pickChief(roster)
  if(!agent)return new Response("Choose a workspace agent.",{status:400})
  return {ctx,body,agent,conversation,id,roster}
}
