// Linux loopback fixture. Uses real approval, queue, worker, artifact store and
// result projection. The provider and external integrations cannot make calls.
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { guide, beaconReport } from "../../lib/beacon.ts"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, owner, peer, workspace, projects } from "./chief-fixture.mjs"
import { rollupRunEventsEconomics } from "../../lib/run-economics.ts"
import { EVENT } from "../../lib/task-runs.ts"

async function handlers(fakes) {
  const real = new Set([
    "queue","task-runs","briefs","briefs-store","brief-runner","brief-runner-rules","worker",
    "artifact-thread","artifact-store","worker-upstream-pure","agent-mode","run-resume",
    "run-economics","critic-gate","decisions","swarm-dag","run-output-pure","html-preview-pure",
    "chief-turn","landing-sync","assistant-api","assistant-store","beacon","swarm-synthesis","swarm-types","swarm-synthesis-server",
  ])
  const bundle = await build({
    stdin: {resolveDir:new URL("../../",import.meta.url).pathname,contents:`
      export { POST as approve } from "./app/api/briefs/[id]/approve/route"
      export { PATCH as move } from "./app/api/conversations/[id]/route"
      export { GET as progress } from "./app/api/briefs/[id]/route"
      export { GET as artifact } from "./app/api/inbox/artifacts/[id]/route"
      export { createBriefs } from "./lib/briefs-store"
      export { detailForUser } from "./lib/assistant-api"
      export { complete, claimNext, getRun } from "./lib/queue"
      export { processRun, runTick } from "./lib/worker"
    `},
    bundle:true,platform:"node",format:"cjs",packages:"external",write:false,
    plugins:[{name:"disposable",setup(builder){
      builder.onResolve({filter:/^(@\/lib\/|next\/server|ai$|@ai-sdk\/|@supabase\/)/},({path})=>{
        if (path.startsWith("@/lib/") && real.has(path.slice(6))) return
        return {path:"stub",namespace:"local"}
      })
      builder.onLoad({filter:/.*/,namespace:"local"},()=>({contents:"module.exports = adapters"}))
    }}],
  })
  const mod={exports:{}}
  new Function("module","require","adapters",bundle.outputFiles[0].text)(mod,createRequire(import.meta.url),
    new Proxy(fakes,{get(target,key){
      if(key==="__esModule")return true
      if(key in target)return target[key]
      return ()=>{throw Error("Unexpected external adapter "+String(key))}
    }}))
  return mod.exports
}

async function setup(t,install=true) {
  delete process.env.DOCK_TEST_SPECIALIST_ENROLL
  delete process.env.DOCK_TEST_SPECIALIST_DISPATCH
  delete process.env.DOCK_TEST_SPECIALIST_BRIEF
  const root=mkdtempSync("/tmp/chief-specialist-")
  const pg=await cluster(root,t)
  const {db,session}=await startPostgrest(pg,t,async c=>{
    await prepare(c)
    await c.query(readFileSync(new URL(install?"../../db/pilots/specialist-v1.sql":"../../db/migrations/0021_dag_claim_readiness.sql",import.meta.url),"utf8"))
    await c.query("insert into workspace_members(workspace_id,user_id,role) select id,owner_id,'owner' from workspaces on conflict do nothing; grant select on workspace_members to service_role")
    await c.query(readFileSync(new URL("../../db/migrations/0012_decisions.sql",import.meta.url),"utf8"))
    const members=readFileSync(new URL("../../db/migrations/0022_workspace_members.sql",import.meta.url),"utf8")
    await c.query(members.slice(members.indexOf("-- task_runs"),members.indexOf("-- devices",members.indexOf("-- task_runs"))))
    await c.query(members.slice(members.indexOf("-- task_run_events:"),members.indexOf("-- messages:")))
    await c.query(`
      alter table projects add monthly_spend_cap_cents integer;
      alter table agents add workspace_id uuid,add runtime_agent text,add display_name text,add kind text;
      insert into agents values(gen_random_uuid(),'${workspace}','vic','Chief','chief_of_staff'),
        (gen_random_uuid(),'${workspace}','growth','Growth','specialist');
      grant select on decisions to authenticated;
      grant insert,update on task_runs to authenticated;
      grant select,insert,update on all tables in schema public to service_role;
    `)
  })
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const admin=session("service_role",owner),client=session("authenticated",owner)
  const ctx={userId:owner,workspaceId:workspace,role:"owner",supabase:client}
  const fx={kicks:[],calls:0,notifications:0,costUsd:0.03,output:""}
  const api=await handlers({
    NextResponse:Response,after:callback=>fx.kicks.push(callback),
    currentUser:async()=>({id:owner}),sessionClient:async()=>client,
    resolveUserWorkspace:async()=>({workspaceId:workspace,role:ctx.role}),adminClient:()=>admin,
    listSpecialistCraftLessons:async()=>[],resolveModel:()=>null,resolveModelRef:()=>"fixture:test",buildModel:ref=>ref!=="fixture:test"?null:({model:{},provider:"fake",label:"fixture:test"}),
    createShipyardCapture:()=>({calls:[]}),collectRunTelemetry:()=>({costUsd:fx.costUsd}),
    resolveCreatorPermissions:async()=>({creatorUserId:owner,github:{},commerce:{},shipyard:{source:"none"}}),
    profile:()=>null,loadSpecialistPromptInjection:async()=>null,buildWorkerTools:()=>({}),
    prepareBeacon:async()=>guide([],"growth","Fir"),weeklyMarker:"weekly",trackerCheck:"track",updatePrompt:"update",
    getConversation:async()=>null,listConversations:async()=>[],isInstanceOwnerEmail:()=>false,
    connectorRunFinished:async()=>{fx.notifications++},syncWorkspaceKnowledge:async()=>{},
    weeklyRows:()=>null,generateText:async ({prompt,maxRetries})=>{
      assert.equal(maxRetries,install?0:undefined)
      fx.calls++
      assert.match(prompt,/Fir/)
      await fx.duringCall?.()
      return {text:fx.output,steps:[]}
    },
  })
  return {fx,api,db,admin,client,ctx,session}
}

test("a superseded worker cannot announce a terminal result",async t=>{
  const {api,db,admin,fx}=await setup(t)
  const id=randomUUID()
  await db.query(`insert into task_runs(id,workspace_id,owner_id,agent_key,target,status,payload,lease_owner,lease_until)
    values($1,$2,$3,'growth','cloud','running','{}','new',now()+interval '1 minute')`,[id,workspace,owner])
  assert.equal(await api.complete(admin,id,"stale",{status:"succeeded",output:"wrong"}),false)
  assert.equal((await db.query("select * from task_run_events where run_id=$1",[id])).rowCount,0)
  assert.equal(fx.notifications,0)
})

test("without the SQL pilot, normal approval runs and a direct member marker cannot dispatch on the new worker",async t=>{
  const {api,admin,client,db,session,fx}=await setup(t,false)
  const projectId=projects[0],conversationId=randomUUID()
  await db.query("insert into conversations(id,workspace_id,owner_id,project_id,title,agent) values($1,$2,$3,$4,'Fir','vic')",[conversationId,workspace,owner,projectId])
  const [brief]=await api.createBriefs(client,{workspaceId:workspace,ownerId:owner},{projectId,conversationId,defaultAgentKey:"vic",
    proposals:[{goal:"Fir",context:"Test",deliverables:["Memo"],budgetCents:40,riskFlags:[],assignments:[{agentKey:"growth",prompt:"Assess Fir",skills:[]}]}]})
  const response=await api.approve(new Request("http://localhost/",{method:"POST"}),{params:Promise.resolve({id:brief.id})})
  assert.equal(response.status,201)
  const [id]=(await response.json()).runIds
  const plain=await api.getRun(admin,id)
  assert.equal(plain.payload.specialistReceipt,undefined)
  fx.output="Fir memo"
  await fx.kicks.shift()()
  assert.equal((await api.getRun(admin,id)).status,"succeeded")
  assert.equal(fx.calls,1)
  // 0022 alone still permits member-authored task rows. Never treat the
  // marker as proof. Without the new SQL an OLD binary remains unsafe.
  const forged=randomUUID()
  const result=await session("authenticated",peer).from("task_runs").insert({
    id:forged,workspace_id:workspace,owner_id:owner,project_id:projectId,target:"cloud",agent_key:"growth",
    payload:{specialistReceipt:1,briefId:randomUUID(),prompt:"Fir"},model:"fixture:test",
  })
  assert.equal(result.error,null)
  const held=await api.claimNext(admin,"legacy")
  assert.equal(held.id,forged)
  assert.equal(await api.processRun(admin,held,{workerId:"legacy"}),"specialist_held")
  assert.equal(fx.calls,1)
  assert.equal((await db.query("select id from task_run_events where kind='specialist_dispatch'")).rowCount,0)
})

test("source move racing a specialist reservation cannot commit both changes",async t=>{
  const {api,client,db,session,admin}=await setup(t)
  const projectId=projects[0],member=session("authenticated",peer)
  for(let i=0;i<4;i++){
    const conversationId=randomUUID()
    await db.query("insert into conversations(id,workspace_id,owner_id,project_id,title,agent) values($1,$2,$3,$4,'Fir','vic')",[conversationId,workspace,owner,projectId])
    const [brief]=await api.createBriefs(client,{workspaceId:workspace,ownerId:owner},{projectId,conversationId,defaultAgentKey:"vic",
      proposals:[{goal:"Fir",context:"Test",deliverables:["Memo"],budgetCents:40,riskFlags:[],assignments:[{agentKey:"growth",prompt:"Assess Fir",skills:[]}]}]})
    const params={p_run:randomUUID(),p_snapshot:brief}
    assert.ok((await member.rpc("reserve_specialist_v1",params)).error)
    const stale=await admin.rpc("reserve_specialist_v1",{...params,p_snapshot:{...brief,goal:"Altered"}})
    assert.equal(stale.error,null)
    assert.equal(stale.data,null)
    const move=()=>member.from("conversations").update({project_id:projects[1]}).eq("id",conversationId).select()
    const reserve=()=>admin.rpc("reserve_specialist_v1",params)
    const outcomes=await Promise.all(i%2?[move(),reserve()]:[reserve(),move()])
    assert.equal(outcomes.filter(o=>!o.error && o.data?.length).length,1)
    const [row]=(await db.query("select b.specialist_fence,c.project_id from project_briefs b join conversations c on c.id=b.conversation_id where b.id=$1",[brief.id])).rows
    assert.equal(row.project_id,row.specialist_fence?projectId:projects[1])
  }
})

test("mixed workers, direct member writes and stale authorization cannot dispatch marked work",async t=>{
  const {api,admin,client,db,session,fx}=await setup(t)
  delete process.env.DOCK_TEST_SPECIALIST_ENROLL
  delete process.env.DOCK_TEST_SPECIALIST_DISPATCH
  const member=session("authenticated",peer)
  const id=randomUUID(), origin=randomUUID(), projectId=projects[0]
  const args={p_worker:"legacy",p_lease_seconds:60}
  const claim={...args,p_workspace:workspace,p_run:null}
  const forged={id,owner_id:owner,workspace_id:workspace,project_id:projectId,target:"cloud",agent_key:"growth",
    payload:{specialistReceipt:1,briefId:randomUUID(),prompt:"Fir"}}
  for(const actor of [member,client]){
    for (const specialist_fence of [null, forged.payload.briefId]){
      const injection=await actor.from("task_runs").insert({...forged,specialist_fence})
      assert.ok(injection.error)
    }
    assert.ok((await actor.rpc("claim_specialist_v1",claim)).error)
  }
  assert.equal(await api.processRun(admin,{id,workspaceId:workspace,payload:forged.payload},{workerId:"legacy"}),"specialist_held")
  assert.equal(fx.calls,0)
  await db.query("insert into conversations(id,workspace_id,owner_id,project_id,title,agent) values($1,$2,$3,$4,'Fir','vic')",[origin,workspace,owner,projectId])
  const [brief]=await api.createBriefs(client,{workspaceId:workspace,ownerId:owner},{projectId,conversationId:origin,
    defaultAgentKey:"vic",proposals:[{goal:"Fir",context:"Test",deliverables:["Memo"],budgetCents:40,riskFlags:[],
      assignments:[{agentKey:"growth",prompt:"Assess Fir",skills:[]}]}]})
  process.env.DOCK_TEST_SPECIALIST_ENROLL=workspace
  process.env.DOCK_TEST_SPECIALIST_BRIEF=brief.id
  const response=await api.approve(new Request("http://localhost/",{method:"POST"}),{params:Promise.resolve({id:brief.id})})
  assert.equal(response.status,201)
  const [run]=(await response.json()).runIds
  delete process.env.DOCK_TEST_SPECIALIST_ENROLL
  const legacy=await admin.rpc("claim_task_run",args)
  assert.equal(legacy.error,null)
  assert.deepEqual(legacy.data,[])
  assert.equal(await api.claimNext(admin,"disabled"),null)
  const direct=await admin.from("task_runs").update({status:"leased",lease_owner:"old-brief",attempts:1}).eq("id",run)
  assert.match(direct.error?.message ?? "",/versioned claim required/)
  for (const actor of [member,client]){
    const task=await actor.from("task_runs").update({payload:{},specialist_fence:null}).eq("id",run).select()
    assert.deepEqual(task.data,[])
    const edit=await actor.from("project_briefs").update({state:"proposed",specialist_fence:null}).eq("id",brief.id).select()
    assert.deepEqual(edit.data,[])
    const move=await actor.from("conversations").update({project_id:projects[1]}).eq("id",origin)
    assert.match(move.error?.message ?? "",/active specialist/)
    const bogus=await actor.from("ledger_entries").insert({workspace_id:workspace,owner_id:owner,project_id:projectId,run_id:run,
      brief_id:brief.id,kind:"run_succeeded",summary:"false",agent_key:"growth",cost_cents:10})
    assert.equal(bogus.error?.code,"42501")
  }
  const rivals=await Promise.all([admin.rpc("claim_specialist_v1",claim),session("service_role",owner).rpc("claim_specialist_v1",claim)])
  assert.equal(rivals.flatMap(r=>r.data??[]).length,1)
  const leased=await api.getRun(admin,run)
  const processOne=r=>api.processRun(admin,r,{workerId:"legacy",deadlineMs:Date.now()+60000,maxRuns:1})
  assert.equal(await processOne(leased),"specialist_held")
  process.env.DOCK_TEST_SPECIALIST_DISPATCH=workspace
  assert.equal(await processOne({...leased,payload:{...leased.payload,prompt:"Different"}}),"specialist_held")
  assert.equal(await processOne({...leased,attempts:2}),"specialist_held")
  await db.query("update workspace_members set role='member' where workspace_id=$1 and user_id=$2",[workspace,owner])
  assert.equal(await processOne(leased),"specialist_held")
  assert.equal(fx.calls,0)
  assert.equal((await api.getRun(admin,run)).spentCents,0)
  assert.equal((await db.query("select id from task_run_events where run_id=$1 and kind='specialist_dispatch'",[run])).rowCount,0)
})

test("three consecutive founder approvals keep work, spend and evidence in thread B",async t=>{
  const {api,db,client,admin,ctx,fx,session}=await setup(t)
  const projectId=projects[0], scope={workspaceId:workspace,ownerId:owner}
  const a=randomUUID(),b=randomUUID()
  // A is the central thread and the most recently touched. All work originates in B.
  await db.query(`insert into conversations(id,workspace_id,owner_id,project_id,title,agent,created_at,updated_at)
    values ($1,$3,$4,$5,'Central','vic',now()-interval '1 day',now()),
           ($2,$3,$4,$5,'Partnerships','vic',now(),now()-interval '1 hour')`,[a,b,workspace,owner,projectId])
  const rows=async (sql,args=[])=>(await db.query(sql,args)).rows
  const tick=(service=admin)=>api.runTick(service,{workerId:"fixture-cron",deadlineMs:Date.now()+60000,maxRuns:1})
  const approve=id=>api.approve(new Request("http://localhost/api/briefs/"+id+"/approve",{method:"POST"}),{params:Promise.resolve({id})})
  const progress=async id=>{
    const r=await api.progress(new Request("http://localhost/api/briefs/"+id+"?progress=1"),{params:Promise.resolve({id})})
    assert.equal(r.status,200)
    return (await r.json()).progress
  }
  const jobs=[
    ["Assess Fir vs Oak on 2026-03-01 UTC. Contact log: Fir 2026-02-15, Oak 2026-02-16.","Fir reached 14 days on March 1. Oak is at 13 days. Source: contact log, February 15 and 16."],
    ["Build the partnership forecast table. Weighted USD: Fir 100, Oak 400, Elm 20.","<table><tr><th>Company<th>Weighted revenue<tr><td>Fir<td>$100<tr><td>Oak<td>$400<tr><td>Elm<td>$20</table><p>Forecast $520</p>"],
    ["Prepare an unsent follow-up draft for Fir.","<main><h1>Fir follow-up</h1><p>Could we discuss the pilot next Tuesday?</p><p>Draft only</p></main>"],
  ]
  process.env.DOCK_TEST_SPECIALIST_DISPATCH=workspace
  const stage=async goal=>{
    const [brief]=await api.createBriefs(client,scope,{projectId,conversationId:b,defaultAgentKey:"vic",
      proposals:[{goal,context:"Fictional partnership records",deliverables:["Private result"],riskFlags:[],budgetCents:40,
        assignments:[{agentKey:"growth",prompt:goal,skills:[]}]}]})
    process.env.DOCK_TEST_SPECIALIST_ENROLL=workspace
    process.env.DOCK_TEST_SPECIALIST_BRIEF=brief.id
    return brief.id
  }
  for (const [i,[goal,answer]] of jobs.entries()) {
    const id=await stage(goal)
    fx.output=i===0?answer:'```html title="Partner '+i+'"\n<!doctype html><html><body>'+answer+'</body></html>\n```'
    assert.equal(fx.calls,i)
    assert.equal((await rows("select id from task_runs")).length,i)
    const response=await approve(id)
    const approval=await response.json()
    assert.equal(response.status,201,JSON.stringify(approval))
    const [runId]=approval.runIds
    assert.deepEqual(approval.runIds,[approval.brief.runId])
    assert.equal((await approve(id)).status,200)
    assert.equal(fx.kicks.length,2)
    const [runner]=fx.kicks.splice(0)
    delete process.env.DOCK_TEST_SPECIALIST_ENROLL
    const queued=await api.getRun(admin,runId)
    assert.equal(queued.payload.conversationId,b)
    assert.equal(queued.payload.stepId,"s1")
    assert.equal(queued.payload.specialistReceipt,1)
    assert.equal(queued.spentCents,0)
    assert.equal((await progress(id)).queued,true)
    assert.equal((await progress(id)).meteredCostUsd,null)
    if(i===0){
      const move=await api.move(new Request("http://localhost/api/conversations/"+b,{
        method:"PATCH",body:JSON.stringify({projectId:null}),
      }),{params:Promise.resolve({id:b})})
      assert.equal(move.status,409)
    }
    if(i===2) await db.query(`
      create function lose_receipt() returns trigger language plpgsql as $$
      begin if new.cost_cents is not null then raise exception 'lost receipt'; end if; return new; end; $$;
      create trigger lost before insert on ledger_entries for each row execute function lose_receipt()`)
    // Exercise each lane alone and race the two independent clients.
    const outcomes=i===0?await runner():i===1?await tick():await Promise.all([runner(),tick(session("service_role",owner))])
    const terminal=await api.getRun(admin,runId)
    assert.equal(terminal.status,"succeeded",JSON.stringify([outcomes,terminal.error]))
    assert.equal(terminal.attempts,1)
    assert.equal(terminal.spentCents,3)
    assert.ok(terminal.output.includes(answer))
    const messages=()=>rows("select * from messages where meta->>'runId'=$1",[runId])
    if(i===2){
      delete process.env.DOCK_TEST_SPECIALIST_DISPATCH
      assert.deepEqual(await messages(),[])
      assert.equal((await api.detailForUser(ctx,b)).messages.some(m=>m.meta?.runId===runId),false)
      assert.deepEqual(await rows("select state from project_briefs where id=$1",[id]),[{state:"running"}])
      await db.query("drop trigger lost on ledger_entries")
    }
    await tick(session("service_role",owner))
    await tick()
    const events=await rows("select kind,data from task_run_events where run_id=$1",[runId])
    const count=kind=>events.filter(e=>e.kind===kind).length
    assert.equal(count("specialist_dispatch"),1)
    const report=beaconReport([{id:runId,agent:"growth",status:terminal.status,at_time:terminal.finishedAt,surface:"Work",negative:false,events}])
    assert.equal(report.reportedUsd,0.03)
    assert.ok(report.lessons.every(l=>!l.wins))
    assert.equal(count(EVENT.completed),1)
    assert.equal(count(EVENT.started),1)
    assert.equal(count(EVENT.modelCall),1)
    assert.equal(rollupRunEventsEconomics(events).meteredCostUsd,0.03)
    assert.equal((await progress(id)).meteredCostUsd,0.03)
    assert.equal(fx.calls,i+1)
    assert.equal(fx.notifications,i+1)
    assert.deepEqual(await rows("select cost_cents from ledger_entries where run_id=$1 and cost_cents is not null",[runId]),[{cost_cents:3}])
    assert.deepEqual(await rows("select state from project_briefs where id=$1",[id]),[{state:"succeeded"}])
    const receipts=await messages()
    assert.equal(receipts.length,1)
    assert.equal(receipts[0].conversation_id,b)
    const detail=await api.detailForUser({...ctx,supabase:session("authenticated",owner)},b)
    const result=detail.messages.find(m=>m.id===receipts[0].id)
    assert.equal(result.meta.briefId,id)
    assert.equal(result.meta.kind,"result")
    assert.ok(result.text.includes(answer))
    if(i){
      const artifactId=result.meta.artifactId
      assert.equal(result.meta.artifactVersion,1)
      const r=await api.artifact(new Request("http://localhost/api/inbox/artifacts/"+artifactId),{params:Promise.resolve({id:artifactId})})
      assert.equal(r.status,200)
      const saved=await r.json()
      assert.equal(saved.id,artifactId)
      assert.ok(saved.html.includes(answer))
      assert.equal(saved.version,1)
    }
    assert.deepEqual(await rows("select id from messages where conversation_id=$1",[a]),[])
  }

  process.env.DOCK_TEST_SPECIALIST_DISPATCH=workspace
  const start=async()=>{
    const r=await approve(await stage("Assess Fir."))
    assert.equal(r.status,201)
    fx.kicks.splice(0)
    return (await r.json()).runIds[0]
  }
  const unknown=await start()
  fx.costUsd=null
  fx.output=""
  await tick()
  const empty=await api.getRun(admin,unknown)
  assert.equal(empty.status,"failed")
  assert.ok(empty.spentCents>0)
  const events=await rows("select kind,data from task_run_events where run_id=$1",[unknown])
  assert.equal(events.filter(e=>e.kind===EVENT.costUnknown).length,1)
  assert.equal(rollupRunEventsEconomics(events).meteredCostUsd,null)
  const [failure]=await rows("select meta from messages where meta->>'runId'=$1",[unknown])
  assert.equal(failure.meta.status,"failed")
  assert.ok(!failure.meta.artifactId)
  assert.equal((await progress(failure.meta.briefId)).meteredCostUsd,null)
  const decision=randomUUID()
  await db.query("insert into decisions(id,workspace_id,owner_id,kind,title,artifact_ref,artifact_hash,requested_by_run) values ($1,$2,$3,'review','Review','github:pr:fixture',repeat('0',64),$4)",[decision,workspace,owner,unknown])
  assert.equal((await progress(failure.meta.briefId)).decision,decision)
  await db.query("update decisions set expires_at=now()-interval '1 day' where id=$1",[decision])
  assert.ok(!(await progress(failure.meta.briefId)).decision)
  const lost=await start()
  fx.output="Uncommitted reply"
  fx.duringCall=()=>db.query("update task_runs set lease_until=now()-interval '1 hour' where id=$1",[lost])
  const calls=fx.calls
  await tick()
  assert.equal(fx.calls,calls+1)
  assert.equal((await api.getRun(admin,lost)).spentCents,0)
  assert.deepEqual(await rows("select id from messages where meta->>'runId'=$1",[lost]),[])
  assert.deepEqual(await rows("select id from task_run_events where run_id=$1 and kind=any($2)",[lost,[EVENT.completed,EVENT.modelCall,"artifact_delivered"]]),[])
  fx.duringCall=null
  await tick()
  await tick()
  assert.equal(fx.calls,calls+1)
  const stopped=await api.getRun(admin,lost)
  assert.equal(stopped.status,"failed")
  assert.match(stopped.error,/interrupted/)
  const early=await start()
  assert.equal((await api.claimNext(admin,"abandoned")).id,early)
  await db.query("update task_runs set lease_until=now()-interval '1 hour' where id=$1",[early])
  fx.output="Fresh result"
  await tick()
  assert.equal((await api.getRun(admin,early)).status,"succeeded")
  assert.equal(fx.calls,calls+2)
  assert.deepEqual(await rows("select meta->>'status' as status from messages where meta->>'runId'=$1",[lost]),[{status:"failed"}])
})
