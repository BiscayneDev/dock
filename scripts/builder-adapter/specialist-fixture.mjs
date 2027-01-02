// Linux loopback fixture. Uses real approval, queue, worker, artifact store and
// result projection. The provider and external integrations cannot make calls.
import assert from "node:assert/strict"
import { guide } from "../../lib/beacon.ts"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, owner, workspace, projects } from "./chief-fixture.mjs"

async function handlers(fakes) {
  const real = new Set([
    "tinker/contract","tinker/runs","tinker/worker","mcp-protocol",
    "queue","task-runs","briefs","briefs-store","brief-runner","brief-runner-rules","worker",
    "artifact-thread","artifact-store","worker-upstream-pure","agent-mode","run-resume",
    "run-economics","critic-gate","decisions","swarm-dag","run-output-pure","html-preview-pure",
    "chief-turn","landing-sync","assistant-api","assistant-store","beacon","swarm-synthesis","swarm-types","swarm-synthesis-server",
  ])
  const bundle = await build({
    stdin: {resolveDir:new URL("../../",import.meta.url).pathname,contents:`
      export { POST as tinker } from "./app/tinker/runs/route"
      export { GET as review } from "./app/api/swarm/route"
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
      builder.onResolve({filter:/^\.\.\/(inference|inference\/shipyard-capture|source-recall|shipyard-connect-server)$/},
        ()=>({path:"stub",namespace:"local"}))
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

export async function setup(t,install=true) {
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
      grant select on agents,decisions to authenticated;
      grant insert,update on task_runs to authenticated;
      grant select,insert,update on all tables in schema public to service_role;
    `)
  })
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const admin=session("service_role",owner),client=session("authenticated",owner)
  const ctx={userId:owner,workspaceId:workspace,role:"owner",supabase:client}
  const fx={kicks:[],calls:0,notifications:0,costUsd:0.03,output:""}
  const api=await handlers({
    tinkerAccess:async request=>({body:await request.json(),ctx,agent:{isChief:true}}),
    sourceContext:async()=>null,reportFor:async()=>({lessons:[]}),createClient:()=>admin,
    NextResponse:Response,after:callback=>fx.kicks.push(callback),
    ensureWorkspace:async()=>({id:workspace,role:ctx.role}),
    loadWorkspaceState:async()=>({
      chief:{displayName:"Chief"},projects:[{id:projects[0],name:"Partnerships"}],
      agents:[{runtimeAgent:"growth",displayName:"Growth"}],
    }),
    extractSharePathFromEvents:()=>null,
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
      if (fx.generate) return fx.generate(prompt,maxRetries)
      assert.equal(maxRetries,install?0:undefined)
      fx.calls++
      assert.match(prompt,/Fir/)
      await fx.duringCall?.()
      return {text:fx.output,steps:[]}
    },
  })
  return {fx,api,db,admin,client,ctx,session}
}

export async function setupTinker(t) {
  // The queue's events fallback must use the same local service client.
  process.env.DOCK_TINKER_QUEUE="1"
  process.env.NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1"
  process.env.SUPABASE_SERVICE_ROLE_KEY="fixture"
  const fixture=await setup(t,false)
  await fixture.db.query("insert into agents values(gen_random_uuid(),$1,'builder','Builder','specialist')",[workspace])
  return fixture
}
