import type { SupabaseClient } from '@supabase/supabase-js'
import { isDeepStrictEqual } from 'node:util'
import { enqueueRun, tinkerApprovalId, type EnqueueInput } from '../queue'
import { resolveModelRef } from '../inference'
import { SHIPYARD_AUTO_MODEL } from '../route-preview'
import { loadRoster } from '../briefs-store'
import { codingAgent } from './delegate'
import { documentFrom, parseBuild, readRef, requiredButtons } from './contract'

type Actor = { workspaceId:string; ownerId:string; tokenId?:string }

// Service-role and session clients use the same scope and ancestry checks.
export async function readRevision(db:SupabaseClient, actor:Actor, id:string) {
  const { data, error } = await db.from('task_runs')
    .select('id,workspace_id,owner_id,status,payload,output,agent_key,spent_cents,budget_cents')
    .eq('id',id).eq('workspace_id',actor.workspaceId).eq('owner_id',actor.ownerId).maybeSingle()
  const ref=data && readRef(data.payload)
  if(error||!ref||data.status!=='succeeded'||typeof data.output!=='string')throw Error('Revision unavailable')
  const html=documentFrom(data.output)
  if(!html)throw Error('Invalid parent output')
  return {runId:id,html,parentRunId:ref.parentRunId,coder:data.agent_key,requiredLabels:requiredButtons(data.payload.prompt)}
}

export async function fileExperiment(db:SupabaseClient, actor:Actor, args:Record<string,unknown>,
  tinkerApproval?:EnqueueInput['tinkerApproval']){
  if(process.env.DOCK_TINKER_QUEUE!=='1')throw Error('Enable Tinker on the updated worker and Dock server first')
  if(process.env.DOCK_TINKER_WORKSPACE && process.env.DOCK_TINKER_WORKSPACE!==actor.workspaceId)throw Error('Tinker is not enabled for this workspace')
  const {prompt,budgetCents,parentRunId}=parseBuild(args)
  // Recover what was approved, not what today's roster and prices would assign.
  // The route rechecks current owner, Chief and thread permissions on every read.
  if(tinkerApproval?.lookupOnly){
    if(actor.tokenId!==undefined)throw Error('Owner receipt required')
    const runId=tinkerApprovalId(actor.workspaceId,actor.ownerId,tinkerApproval.id)
    const {data,error}=await db.from('task_runs').select('status,agent_key,payload')
      .eq('id',runId).eq('workspace_id',actor.workspaceId).eq('owner_id',actor.ownerId)
      .eq('actor_kind','owner').eq('acting_as',actor.ownerId).is('actor_ref',null)
      .eq('target','cloud').eq('budget_cents',budgetCents).is('project_id',null).is('agent_id',null).maybeSingle()
    const ref=data && readRef(data.payload)
    if(error||!ref||!isDeepStrictEqual(data.payload,{
      prompt,mode:'explore',tinker:{version:1,chief:ref.chief,parentRunId,approvalScope:tinkerApproval.scope},
    }))throw Error('Receipt unavailable')
    return {runId,status:data.status,agentKey:data.agent_key,chief:ref.chief,parentRunId,budgetCents}
  }
  const estimate=Number(process.env.WORKER_CALL_ESTIMATE_CENTS)
  const minimum=2*(Number.isFinite(estimate)&&estimate>0?Math.ceil(estimate):10)
  if(budgetCents<minimum)throw Error('Budget must cover the brief and build ('+minimum+' cents minimum)')
  const max=Number(process.env.WORKER_MAX_BUDGET_CENTS)
  if(Number.isFinite(max)&&max>0&&budgetCents>max)throw Error('Budget exceeds worker limit')
  if(parentRunId)await readRevision(db,actor,parentRunId)
  const roster=await loadRoster(db,actor.workspaceId)
  const lead=roster.find(a=>a.isChief)
  const coder=lead && codingAgent(roster,lead)
  if(!lead||!coder)throw Error('The workspace needs Chief and a coding specialist')
  const model=process.env.DOCK_TINKER_MODEL||resolveModelRef(coder.key)||resolveModelRef(lead.key)||SHIPYARD_AUTO_MODEL
  const run=await enqueueRun(db,{
    workspaceId:actor.workspaceId,ownerId:actor.ownerId,projectId:null,agentId:null,
    target:'cloud',agentKey:coder.key,model,prompt,budgetCents,mode:'explore',
    actorKind:actor.tokenId?'agent_token':'owner',actorRef:actor.tokenId??null,
    tinker:{version:1,chief:lead.key,parentRunId},tinkerApproval,
  })
  return {runId:run.id,status:run.status,agentKey:coder.key,chief:lead.key,parentRunId,budgetCents}
}
