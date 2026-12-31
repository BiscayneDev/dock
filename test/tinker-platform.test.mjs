import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import {tinkerCommand} from '../bin/tinker-cli.mjs'
import {workspaceTool} from '../bin/mcp-client.js'
import * as protocol from '../lib/mcp-protocol.ts'
import * as rules from '../lib/agent-token-rules.ts'
import * as contract from '../lib/tinker/contract.ts'
import {checkedDocument} from '../lib/tinker/validate.ts'
import {trackerDocument} from '../lib/tinker/tracker.ts'
import * as delegation from '../lib/tinker/delegate.ts'

const id='fc9b5a32-a709-4ad1-be16-073231d63ca9'
const html='<!doctype html><html><body><button>Try</button><script>let count=0</script></body></html>'
const build=['build','--prompt','Make a quote calculator','--budget','100']
function load(path,deps){
  const src=readFileSync(new URL('../'+path+'.ts',import.meta.url),'utf8')
  const {outputText}=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
  const exports={}
  runInNewContext(outputText,{exports,Error,require:()=>deps,process:{env:{DOCK_TINKER_QUEUE:'1'}},Response,AbortSignal})
  return exports
}
// Real command, JSON-RPC encoding, route, authorization checks and submission.
// Replace the token lookup, persistence and model calls at the I/O boundaries.
function harness(scopes=['read','file_run']){
  let row
  const runs=new Map()
  const db={from(table){
    const filters={}
    return {select(){return this},is(k,v){return this.eq(k,v)},eq(k,v){filters[k]=v;return this},maybeSingle(){
      if(table==='workspaces')return {data:filters.id==='A'?{owner_id:'owner'}:null}
      if(table==='workspace_agent_tokens')return {data:filters.id==='credential'&&filters.workspace_id==='A'&&filters.created_by==='owner'&&filters.revoked_at===null?{scopes}:null}
      if(table==='agents')return {data:filters.workspace_id==='A'&&filters.runtime_agent==='builder'?{id:'builder',config:{}}:null}
      if(table==='task_run_events')return {data:null}
      assert.equal(table,'task_runs')
      const saved=runs.get(filters.id)
      return {data:saved&&Object.entries(filters).every(([k,v])=>saved[k]===v)?saved:null}
    },order(){return this},limit(){return this}}
  }}
  const deps={...rules,...protocol,...contract,...delegation,NextResponse:Response,
    adminClient:()=>db,authenticateWorkspaceAgentToken:async()=>({workspaceId:'A',createdBy:'owner',id:'credential',scopes}),
    loadRoster:async()=>[{key:'lead',isChief:true},{key:'builder',displayName:'Builder',isChief:false}],
    resolveModelRef:()=> 'ollama/test',enqueueRun:async(_,input)=>{
      row={id:runs.size?crypto.randomUUID():id,workspace_id:input.workspaceId,owner_id:input.ownerId,agent_key:input.agentKey,payload:{prompt:input.prompt,mode:input.mode,tinker:input.tinker},status:'queued',input}
      runs.set(row.id,row)
      return row
    }}
  const service=load('lib/tinker/runs',deps)
  const {POST}=load('app/api/mcp/route',{...deps,...service,readStoredCrossModelCritique:()=>null})
  const call=(name,args)=>workspaceTool(name,args,{DOCK_MCP_TOKEN:'fixture'},(url,init)=>{
    assert.equal(url.pathname,'/api/mcp');assert.equal(init.redirect,'error')
    assert.equal(init.headers.authorization,'Bearer fixture')
    return POST(new Request(url,init))
  })
  return {send:argv=>tinkerCommand(argv,call),call,row:()=>row,service,db}
}
test('CLI and MCP share the queue contract and token attribution',async()=>{
  const h=harness()
  const job=await h.send(build)
  assert.equal((await h.send(['get',id])).tinker.chief,'lead')
  assert.equal(job.runId,id)
  assert.equal(job.agentKey,'builder')
  assert.equal(job.chief,'lead')
  assert.equal(h.row().input.actorRef,'credential')
  assert.equal(h.row().input.actorKind,'agent_token')
  assert.ok(contract.validJob(h.row().payload))
  assert.equal(h.row().input.budgetCents,100)
  assert.equal(h.row().input.target,'cloud')
  await assert.rejects(h.send([...build,'--parent',id]),/unavailable/)
  Object.assign(h.row(),{status:'succeeded',output:html})
  for(const scope of [{workspaceId:'B',ownerId:'owner'},{workspaceId:'A',ownerId:'other'}]){
    await assert.rejects(h.service.readRevision(h.db,scope,id),/unavailable/)
  }
  assert.equal((await h.send([...build,'--parent',id])).parentRunId,id)
})
test('scope checks, injected authority and invalid budgets fail closed',async()=>{
  const h=harness(['read'])
  await assert.rejects(h.send(build),/scope/)
  await assert.rejects(harness(['file_run']).send([...build,'--parent',id]),/read scope/)
  const w=harness()
  for(const extra of [{workspaceId:'B'},{agentKey:'other'},{publish:true},{ventureBuild:true},{budgetCents:0},{budgetCents:2}]){
    await assert.rejects(w.call('dock_tinker_build',{prompt:'A quote calculator',budgetCents:100,...extra}))
  }
  assert.equal(w.row(),undefined)
  await assert.rejects(workspaceTool('x',{},{DOCK_URL:'http://example.com',DOCK_MCP_TOKEN:'fixture'}),/HTTPS/)
})
test('worker accepts legacy jobs and an optional conversation UUID only',()=>{
 const job={mode:'explore',prompt:'Make it',tinker:{version:1,parentRunId:null,chief:'chief'}}
 assert.equal(contract.validJob(job),true)
 assert.equal(contract.validJob({...job,conversationId:id}),true)
 for(const conversationId of [null,undefined,'','bad',id+'x',42,[id],{}])
   assert.equal(contract.validJob({...job,conversationId}),false)
 for(const extra of [{proposedAction:{}},{briefId:id},{projectId:id},{unknown:true}])
   assert.equal(contract.validJob({...job,conversationId:id,...extra}),false)
})
test('malformed worker jobs and incomplete HTML do not qualify',()=>{
 const ref={version:1,parentRunId:null,chief:'chief'}
 const job={mode:'explore',prompt:'Make it',tinker:ref}
 for(const extra of [{tinker:{}},{proposedAction:{}},{mode:'build'},{briefId:id}])assert.equal(contract.validJob({...job,...extra}),false)
 assert.equal(contract.documentFrom(html.replace('let count=0','/* todo */')),null)
 assert.equal(contract.documentFrom(html.replace('<script>','<script src="a">')),null)
})
function fixtureWorker(h, replies){
 const calls=[],charges=[]
 const worker=load('lib/tinker/worker',{sourceContext:async()=>'',checkedDocument,trackerDocument,...contract,...delegation,...h.service,
   loadRoster:async()=>[{key:'lead',isChief:true},{key:'builder',isChief:false}],canSpend:(s,e,b)=>s+e<=b,
   createShipyardCapture:()=>({}),buildModel:()=>({provider:'ollama',model:{},label:'test'}),
   resolveModelRef:()=>null,heartbeat:()=>true,addEvent:()=>{},EVENT:{modelCall:'usage'},
   generateText:async args=>{calls.push(args);return {steps:[],text:replies.shift()}},
   collectRunTelemetry:()=>({costUsd:0.1}),centsFromUsd:()=>10,addSpend:(_,run,w,cost)=>{charges.push(cost);return run.spentCents+cost}})
 return {worker,calls,charges}
}

test('worker meters both stages and provides no tools or external side effects',async()=>{
 const h=harness()
 await h.send(build)
 const brief='STATELESS: implementation brief'
 const {worker,calls,charges}=fixtureWorker(h,[brief,html,brief])
 const job={...h.row().input,id,payload:h.row().payload,spentCents:0}
 await assert.rejects(worker.buildExperiment(h.db,{...job,agentKey:'wrong'},'worker',10,Date.now()+60000),/Assignment changed/)
 const result=await worker.buildExperiment(h.db,job,'worker',10,Date.now()+60000)
 assert.equal(result.output,html)
 assert.equal(result.spentCents,20)
 assert.deepEqual(charges,[10,10])
 assert.equal(calls.length,2)
 assert.equal(JSON.parse(calls[1].prompt).brief,brief)
 assert.ok(calls.every(c=>!c.tools))
 await assert.rejects(worker.buildExperiment(h.db,{...job,budgetCents:10},'worker',10,Date.now()+60000),/Budget/)
 assert.equal(calls.length,3)
})

const game=html.replace('<body>', '<head>'+contract.appStateMeta+'</head><body>')
 .replace('let count=0', `const state=window.dockState?.load()??{scores:[]};
 document.querySelector("button").onclick=()=>{state.scores.push(1);window.dockState?.save(state)}`)

test('Chief and Builder preserve a game contract when revising without reading private scores',async()=>{
 const h=harness()
 const instant=load('lib/tinker/instant',{trackerDocument,checkedDocument})
 const {POST}=load('app/tinker/runs/route',{...h.service,...instant,...protocol,
   tinkerAccess:async request=>({agent:{isChief:true},body:await request.json(),
     ctx:{supabase:h.db,workspaceId:'A',userId:'owner'}})})
 const post=body=>POST(new Request('https://dock.invalid/tinker/runs',{method:'POST',body:JSON.stringify(body)}))
 const submit=async input=>{
   const res=await post({action:'build',input:{...input,budgetCents:100}})
   assert.equal(res.status,202)
   const row=h.row()
   assert.equal((await res.json()).runId,row.id)
   return {...row.input,id:row.id,payload:row.payload,spentCents:0}
 }
 const prompt='Make a game for Friday'
 assert.deepEqual(await (await post({action:'prepare',prompt})).json(),{available:false})
 const original=await submit({prompt})
 const updated=game.replace('<button>', '<h1>Leaderboard</h1><button>')
 const {worker,calls,charges}=fixtureWorker(h,[
   'SAVE: keep player scores',html,game,
   'STATELESS: add a heading',html,updated,
   'SAVE: preserve history',html,html,
 ])
 const run=job=>worker.buildExperiment(h.db,job,'worker',10,Date.now()+60000)
 assert.equal((await run(original)).output,game)
 assert.match(calls[0].system,/score history/)
 assert.match(calls[1].system,/window\.dockState\?\.load/)
 assert.match(calls[2].system,/window\.dockState\?\.save/)
 const saved=Object.assign(h.row(),{status:'succeeded',output:game,appState:'private-42'})
 const revision=await submit({prompt:'Add a leaderboard',parentRunId:original.id})
 assert.notEqual(revision.id,original.id)
 assert.equal(revision.payload.tinker.parentRunId,original.id)
 assert.equal((await run(revision)).output,updated)
 for(const i of [4,5])assert.equal(JSON.parse(calls[i].prompt).source,game)
 // Both an invalid first draft and a repair that drops persistence must fail.
 assert.equal((await run(revision)).output,null)
 assert.equal(saved.output,game)
 assert.doesNotMatch(JSON.stringify(calls),/private-42/)
 assert.deepEqual(charges,Array(9).fill(10))
})

test('new builds respect state intent and revisions retain the parent protocol',()=>{
 const rows=trackerDocument('Build me an investor pipeline')
 assert.ok(rows)
 assert.equal(checkedDocument(game,game),game)
 assert.equal(checkedDocument(rows,rows),rows)
 for(const broken of [game.replace(contract.appStateMeta,''),game.replace('?.load','?.other'),
    game.replace('?.save','?.other'),game.replace('<head>', '<head><meta name="dock-tracker" content="1">')]){
   assert.equal(checkedDocument(broken),null)
 }
 assert.equal(checkedDocument(rows,game),null)
 assert.equal(checkedDocument(game,rows),null)
 assert.equal(checkedDocument(html,rows),null)
 assert.equal(checkedDocument(html,undefined,true),null)
 assert.equal(checkedDocument(game,undefined,false),null)
 assert.equal(checkedDocument(rows,undefined,false),null)
 assert.equal(checkedDocument(html,undefined,false),html)
 assert.equal(checkedDocument(html),html)
})

test('real worker dispatcher keeps Tinker separate from ordinary and managed runs',async()=>{
 const h=harness()
 await h.send(build)
 const calls=[]
 const gates=await import('../lib/task-runs.ts')
 const policy=load('lib/agent-token-auth',rules)
 const {processRun}=load('lib/worker',{...gates,...policy,...contract,
   guide:(await import("../lib/beacon.ts")).guide,reportFor:async()=>{throw Error("History offline")},
   markRunning:async()=>true,addEvent:async()=>{},listEvents:async()=>[],
   buildExperiment:async()=>{calls.push('build');return {output:html,spentCents:20}},
   complete:async(_db,_id,_worker,result)=>calls.push(result.status),
   resolveCreatorPermissions:()=>{throw Error('Tinker must not load general worker credentials')},
   processVentureBuild:()=>{throw Error('Tinker must not invoke Venture Apps')},
 })
 const opts={workerId:'fixture',deadlineMs:Date.now()+90000}
 const job={...h.row().input,id,payload:h.row().payload,spentCents:0}
 await processRun(h.db,job,opts)
 await processRun(h.db,{...job,payload:{...job.payload,proposedAction:{}}},opts)
 await processRun(h.db,{...job,budgetCents:1},opts)
 await processRun(h.db,{...job,actorRef:'revoked'},opts)
 await processRun(h.db,{...job,ownerId:'former'},opts)
 await processRun(h.db,{...job,agentKey:'missing'},opts)
 assert.deepEqual(calls,['build','succeeded','failed','failed','failed','failed','failed'])
})

test('invalid generated scripts are rejected before completion without executing user code',()=>{
 assert.equal(checkedDocument(html),html)
 assert.equal(checkedDocument(html.replace('let count=0','const broken="unfinished')),null)
 assert.equal(checkedDocument(html.replace('</body>','<script>let bad=;</script></body>')),null)
 assert.ok(checkedDocument(html.replace('let count=0','throw Error("must never execute")')))
})
