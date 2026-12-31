import { sourceContext } from "../source-recall"
import type { SupabaseClient } from '@supabase/supabase-js'
import { generateText } from 'ai'
import { createOpenAI } from '@ai-sdk/openai'
import { resolveModelRef, buildModel, collectRunTelemetry } from '../inference'
import { createCapturingFetch, createShipyardCapture } from '../inference/shipyard-capture'
import { inferenceOrigin, resolveRuntimeShipyardKey } from '../shipyard-connect-server'
import { addEvent, addSpend, heartbeat, type TaskRun } from '../queue'
import { canSpend, centsFromUsd, EVENT } from '../task-runs'
import { orchestrateExperiment, readRef, builderInstruction } from './contract'
import { loadRoster } from '../briefs-store'
import { codingAgent, designAgent } from './delegate'
import { checkedDocument } from './validate'
import { trackerDocument } from './tracker'
import { readRevision } from './runs'

// Executed only after the queue has claimed the run and checked its budget.
// Only bounded source metadata for code questions. No raw files or general tools.
export async function buildExperiment(db:SupabaseClient,run:TaskRun,workerId:string,
  estimate:number,deadline:number,signal?:AbortSignal,hint=""){
  if(process.env.DOCK_TINKER_WORKSPACE && process.env.DOCK_TINKER_WORKSPACE!==run.workspaceId)throw Error('Workspace not enabled')
  const ref=readRef(run.payload)
  if(!ref||!run.model)throw Error('Invalid experiment assignment')
  const roster=await loadRoster(db,run.workspaceId)
  const chief=roster.find(member=>member.isChief&&member.key===ref.chief)
  if(!chief||codingAgent(roster,chief)?.key!==run.agentKey)throw Error('Assignment changed')
  const previous=ref.parentRunId?await readRevision(db,run,ref.parentRunId):null
  const builderModel=run.model
  let spentCents=run.spentCents
  const request = String(run.payload.prompt)
  const instant = !previous && trackerDocument(request)
  if (instant) return { output: checkedDocument(instant), spentCents }
  const designer=designAgent(roster,chief,run.agentKey,request)
  const context=await sourceContext(db,run.workspaceId,request,run.ownerId)
  const generate: Parameters<typeof orchestrateExperiment>[2] = async step=>{
    if(!canSpend(spentCents,estimate,run.budgetCents))throw Error('Budget exhausted')
    const capture=createShipyardCapture({ allowRouteFallback: false })
    // Delegating the brief must not widen the run's approved provider boundary.
    const briefModel=step.role!=='builder' && (process.env.DOCK_TINKER_MODEL||resolveModelRef(ref.chief))
    const resolved=buildModel(briefModel||builderModel,capture)
    if(!resolved)throw Error('Unavailable model')
    let model=resolved.model
    if(resolved.provider==='shipyard'){
      const credential=await resolveRuntimeShipyardKey(db,run)
      if(!('key' in credential))throw Error('Connect Shipyard inference')
      const baseURL=(process.env.SHIPYARD_INFERENCE_URL?.trim()||inferenceOrigin()+'/v1').replace(/\/+$/,'')
      model=createOpenAI({apiKey:credential.key,baseURL,fetch:createCapturingFetch(baseURL,capture)}).chat(resolved.modelId)
    }
    const ms=Math.min(150000,deadline-Date.now()-3000)
    if(ms<=0||signal?.aborted||!await heartbeat(db,run.id,workerId))throw Error('Lease unavailable')
    const directing=step.role==='designer'
    const assignment=directing ? {designer} : {}
    await addEvent(db,run.id,'tinker_build',{stage:step.role,...assignment,chief:ref.chief,coder:run.agentKey,parentRunId:ref.parentRunId})
    const timeout=AbortSignal.timeout(ms)
    const result=await generateText({
      model,system:directing ? step.system : step.system+hint,
      prompt:!directing && context ? JSON.stringify({brief:step.prompt,context}) : step.prompt,
      maxRetries:0,maxOutputTokens:step.maxOutputTokens,abortSignal:signal?AbortSignal.any([signal,timeout]):timeout,
    })
    const telemetry=collectRunTelemetry(result.steps,capture)
    const reported=centsFromUsd(telemetry?.costUsd)
    const cost=Math.min(run.budgetCents-spentCents,reported??estimate)
    spentCents=await addSpend(db,{...run,spentCents},workerId,cost)
    await addEvent(db,run.id,EVENT.modelCall,{role:step.role,...assignment,model:resolved.label,costCents:cost,
      costUsd:telemetry?.costUsd??null,estimated:reported===null})
    if(reported===null)await addEvent(db,run.id,EVENT.costUnknown,{chargedCents:cost})
    return result.text
  }
  const {draft,input,durable}=await orchestrateExperiment(request,previous?.html,generate,designer)
  let output=draft && checkedDocument(draft,previous?.html,durable)
  if(!output && canSpend(spentCents,estimate,run.budgetCents) && deadline-Date.now()>20000){
    output=checkedDocument(await generate({
      role:'builder',maxOutputTokens:6500,
      system:builderInstruction+' Rebuild a smaller complete document. Check script syntax and the required persistence marker, load and save calls. Preserve the previous schema.',
      prompt:JSON.stringify({...input,invalidDraft:draft?.slice(0,12000)}),
    }),previous?.html,durable)
  }
  return {output,spentCents}
}
