import {publisherContext,weeklyReadContext} from "@/lib/tinker/access"
import {weeklyTeam} from "@/lib/weekly-review"
import {updatePrompt} from "@/lib/tinker/flow"
import {trackerCheck} from "@/lib/tinker/records"

// Keep task outputs, private notes and raw payloads out of the artifact.
export async function GET(request:Request) {
  const ctx=await weeklyReadContext(request,publisherContext)
  if(!ctx)return new Response(null,{status:403})
  const scope={workspace_id:ctx.workspaceId,owner_id:ctx.userId}
  const runs=()=>ctx.supabase.from("task_runs")
    .select("id,status,agent_key,actor_ref,updated_at,payload->>prompt,payload->>briefId")
    .match(scope).order("updated_at",{ascending:false})
  const [decisions,active,recent,briefs]=await Promise.all([
    ctx.supabase.from("decisions").select("id,title,requested_by_run,kind,expires_at")
      .match(scope).eq("status","pending").order("created_at",{ascending:false}).limit(100),
    runs().in("status",["running","leased","queued","awaiting_approval"]).limit(100),
    runs().in("status",["succeeded","failed","cancelled"])
      .gte("updated_at",new Date(Date.now()-7*86400000).toISOString()).limit(30),
    ctx.supabase.from("project_briefs").select("id,goal,state").match(scope)
      .eq("state","proposed").limit(50),

  ])
  const pending=(decisions.data??[]).filter(d=>!d.expires_at||Date.parse(d.expires_at)>Date.now())
  const rows=[...active.data??[],...recent.data??[]]
  const ids=[...new Set(rows.map(r=>r.briefId).filter(Boolean))]
  const goals=ids.length ? await ctx.supabase.from("project_briefs").select("id,goal").match(scope).in("id",ids) : null
  const crew=rows.map(r=>{
    const name=weeklyTeam.find(t=>t[0]===r.agent_key)?.[1]||r.agent_key||"Crew"
    const task=r.prompt===updatePrompt?"Weekly actions · GitHub review":
      r.prompt===trackerCheck?"Weekly actions · Next step":
      r.actor_ref?.startsWith("tracker:")?"Tracker review":
      r.briefId?(goals?.data?.find(b=>b.id===r.briefId)?.goal?.slice(0,100)||"Project brief"):String(r.prompt||"Workspace task").replace(/\s+/g," ").slice(0,100)
    return {name,task,status:r.status,at:r.updated_at,brief:r.briefId}
  })
  const attention=[
    ...pending.map(d=>({id:d.id,title:d.title,label:"Approval"})),
    ...(briefs.data??[]).map(b=>({title:b.goal,brief:b.id,label:"Proposed brief"})),
    ...(active.data??[]).filter(r=>r.status==="awaiting_approval"&&!pending.some(d=>d.requested_by_run===r.id))
      .map(r=>({title:r.agent_key+" needs approval",label:"Run"}))
  ]
  return Response.json({attention,crew,partial:!!(decisions.error||briefs.error||active.error),
    crewPartial:!!(active.error||recent.error)},{headers:{"Cache-Control":"private, no-store"}})
}
