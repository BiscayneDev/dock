import { instantBuild } from '@/lib/tinker/instant'
import { tinkerAccess } from '@/lib/tinker/access'
import { fileExperiment, readRevision } from '@/lib/tinker/runs'
import { isUuid } from '@/lib/mcp-protocol'

export async function POST(request:Request){
  const access=await tinkerAccess(request,true)
  if(access instanceof Response)return access
  const {body,ctx,agent}=access
  const db=ctx.supabase
  const actor={workspaceId:ctx.workspaceId,ownerId:ctx.userId}
  const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}})
  try{
    if(body.action==='prepare' || body.action==='commit'){
      if(!agent.isChief)return json({error:'Chief unavailable'},409)
      return json(await instantBuild(db,actor,body.prompt,body.action==='commit'))
    }
    if(body.action==='build'){
      if(!agent.isChief||process.env.DOCK_TINKER_QUEUE!=='1')return json({error:'Queue unavailable'},409)
      const job=await fileExperiment(db,actor,body.input)
      return json(job,202)
    }
    if(body.action==='open'&&isUuid(body.runId))return json(await readRevision(db,actor,body.runId))
    if(body.action!=='list')return json({error:'Invalid action'},400)
    const {data,error}=await db.from('task_runs').select('id,status,created_at,agent_key,spent_cents,budget_cents')
      .eq('workspace_id',actor.workspaceId).eq('owner_id',actor.ownerId)
      .contains('payload',{tinker:{version:1}}).order('created_at',{ascending:false}).limit(25)
    if(error)return json({error:'Could not list experiments'},503)
    return json({runs:data})
  }catch{
    return json({error:'Could not process this request. Check your recent runs before retrying.'},400)
  }
}
