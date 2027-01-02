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
    if(body.action==='build'||body.action==='receipt'){
      if(!agent.isChief||process.env.DOCK_TINKER_QUEUE!=='1')return json({error:'Queue unavailable'},409)
      const lookupOnly=body.action==='receipt'
      const keyed=Object.hasOwn(body,'approvalId')
      if(lookupOnly||keyed){
        if(typeof body.approvalId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.approvalId)||
          typeof body.scope!=='string'||!/^[a-f0-9]{64}$/.test(body.scope))
          return json({error:'Invalid build approval'},400)
      }
      // tinkerAccess already verified the current owner, conversation and project scope.
      const job=await fileExperiment(db,actor,body.input,keyed?{id:body.approvalId,scope:body.scope,lookupOnly}:undefined)
      return json(job,lookupOnly?200:202)
    }
    if(body.action==='open'&&isUuid(body.runId))return json(await readRevision(db,actor,body.runId))
    if(body.action!=='list')return json({error:'Invalid action'},400)
    const query=db.from('task_runs').select('id,status,created_at,agent_key,spent_cents,budget_cents')
      .eq('workspace_id',actor.workspaceId).eq('owner_id',actor.ownerId)
      .contains('payload',{tinker:{version:1}})
    if(body.runId!==undefined){
      if(typeof body.runId!=='string'||!isUuid(body.runId))return json({error:'Invalid run'},400)
      query.eq('id',body.runId)
    }
    const {data,error}=await query.order('created_at',{ascending:false}).limit(25)
    if(error)return json({error:'Could not list experiments'},503)
    return json({runs:data})
  }catch{
    if(body.action==='receipt'||(body.action==='build'&&Object.hasOwn(body,'approvalId')))
      return json({error:'Could not confirm this build. Check Recent builds.'},409)
    return json({error:'Could not process this request. Check your recent runs before retrying.'},400)
  }
}
