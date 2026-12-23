import { tinkerAccess } from "@/lib/tinker/access"


export async function POST(request: Request){
  const access=await tinkerAccess(request,true)
  if(access instanceof Response)return access
  const {ctx,body,id,agent,conversation}=access
  const {prompt,reply,experiment}=body
  if([prompt,reply].some(v=>typeof v!=="string" || !v.trim() || v.length>2400) ||
    (experiment!==undefined && (typeof experiment!=="string" || !/^[a-f0-9-]{36}$/.test(experiment))))
    return new Response(null,{status:400})
  const turns = [
    {role:"user" as const,content:prompt,meta:{kind:"tinker"}},
    {role:"assistant" as const,content:reply,meta:{kind:"tinker",experiment}},
  ]
  if(conversation){
    const {error}=await ctx.supabase.from("messages").insert(turns.map((row,i)=>({
      ...row,conversation_id:id,agent:agent.key,created_at:new Date(Date.now()+i).toISOString()
    })))
    if(error)return new Response(null,{status:500})
    await ctx.supabase.from("conversations").update({agent:agent.key,updated_at:new Date().toISOString(),preview:reply.slice(0,160)}).eq("id",id)
  }else return new Response(null,{status:404})
  return new Response(null,{status:204})
}
