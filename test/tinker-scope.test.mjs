import test from "node:test"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import path from "node:path"
import ts from "typescript"
import { isUuid } from "../lib/mcp-protocol.ts"
import * as board from "../lib/tinker/board.ts"

const origin = "https://fixture.invalid"
const compilerOptions = { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS, esModuleInterop:true }
const scripts = new Map()
function load(name, deps, env) {
  if (!scripts.has(name)) {
    const src = readFileSync(new URL("../" + name + ".ts", import.meta.url), "utf8")
    scripts.set(name, ts.transpileModule(src,{compilerOptions}).outputText)
  }
  const exports = {}
  runInNewContext(scripts.get(name), {
    exports, require:id=>id==="node:path" ? path : deps, URL, Response, Buffer,
    process:{env,cwd:()=>process.cwd()},
  })
  return exports
}

// Exercise the actual publisher, conversation lookup, scope comparison, board CAS
// and embedded action routes. Only the session and I/O boundaries are synthetic.
function fixture() {
  const workspaceId=randomUUID(), userId=randomUUID(), id=randomUUID(), project=randomUUID()
  const env={DOCK_AGENCY_HANDLE:"fixture", DOCK_AGENCY_KEY:"fixture", DOCK_TINKER_QUEUE:"1", DOCK_TINKER_WORKSPACE:workspaceId}
  const conversation={id,workspace_id:workspaceId,owner_id:userId,project_id:project}
  const rows={workspaces:[{id:workspaceId,owner_id:userId}], conversations:[conversation], tinker_boards:[]}
  const effects=[]
  const db={from(table){
    const filter={}
    let update, insert
    return {
      eq(k,v){filter[k]=v;return this},
      match(fields){Object.assign(filter,fields);return this},
      select(fields){this.fields=fields;return this},
      update(values){update=values;return this},
      insert(values){insert=values;return this},
      order(){return this},
      in(){return this},
      gte(){return this},
      limit(){
        assert.ok(["task_runs","projects","decisions","project_briefs"].includes(table))
        return {data:[]}
      },
      single(){return this.maybeSingle()},
      maybeSingle(){
        const matches=rows[table].find(r=>Object.entries(filter).every(([k,v])=>r[k]===v))
        if(insert){
          assert.equal(table,"tinker_boards")
          if(rows[table].length)return {error:{code:"23505"}}
          rows[table].push(insert)
          effects.push("insert")
          return {data:{revision:insert.revision}}
        }
        if(!matches)return {data:null}
        if(update){Object.assign(matches,update);effects.push("update")}
        if(table!=="tinker_boards")return {data:matches}
        const {revision,snapshot,owner_id}=matches
        if(this.fields==="revision,owner_id")return {data:{revision,owner_id}}
        return {data:this.fields==="revision,snapshot"?{revision,snapshot}:{revision}}
      },
    }
  }}
  const ctx={userId,workspaceId,supabase:db,role:"owner"}
  const deps={
    NextResponse:Response,isInstanceOwnerEmail:()=>false,
    resolveWorkspaceGithubRuntimeConfig:async()=>{effects.push("directory");return {}},
    publisherStore:()=>({
      acquire:async()=>{effects.push("acquire");return true},
      release:async()=>effects.push("release"),
      load:async()=>null,
    }),
    readRevision:async()=>({html:"fixture"}),
    snapshot:()=>({name:"fixture",hash:"exact"}),
    trackerBudget:25,key:()=>randomUUID(),resolveModelRef:()=>"fixture",
    readRecords:async()=>{
      effects.push("records")
      return {tools:[{weekly:true,revision:1,count:1,sync:{},records:[{status:"Open"}]}]}
    },
    syncTracker:async(_db,_scope,action)=>{effects.push(action);return {}},
    enqueueRun:async()=>{effects.push("enqueue");return {id:randomUUID()}},
    after:()=>effects.push("scheduled"),
    ...board, createHash, isUuid, adminClient:()=>db, assistantContext:async()=>ctx,
    loadRoster:async()=>[{key:"vic",isChief:true}], pickChief:a=>a[0],
    fileExperiment:async()=>{effects.push("build");return {id:randomUUID()}},
    embeddedTypography:async()=>"",actionDocument:"",previousWeeklyTemplates:[],
    readFile:async file=>readFileSync(file,"utf8"),
  }
  deps.getAssistantConversation=load("lib/assistant-store",deps,env).getAssistantConversation
  Object.assign(deps,load("lib/tinker/access",deps,env))
  const {GET}=load("app/tinker/route",deps,env)
  const routes=Object.fromEntries(["board","runs","turn","preview-check","records","agency"].map(name=>
    [name,load("app/tinker/"+name+"/route",deps,env).POST]))
  const scope=createHash("sha256").update(JSON.stringify(["tinker:v1",workspaceId,userId,id,project])).digest("hex")
  const get=(query="")=>GET(new Request(origin+"/tinker?thread="+id+query))
  const post=(name,data)=>routes[name](new Request(origin+"/tinker/"+name,{
    method:"POST",headers:{origin,"x-tinker":"1"},
    body:JSON.stringify({scope,conversationId:id,...data}),
  }))
  const standalone=(query="")=>GET(new Request(origin+"/tinker"+query))
  const weekly=async(path,headers)=>load("app/"+path+"/route",deps,env).GET(new Request(origin+"/"+path,{headers}))
  return {ctx,rows,conversation,scope,effects,get,post,standalone,weekly}
}

const read={action:"read",revision:0}
const save={action:"save",revision:0,snapshot:{items:[],lines:[]}}
test("Tinker serves the authenticated owner partition and preserves board CAS",async()=>{
  const {scope,get,post,effects}=fixture()
  for(const suffix of ["","&expectedScope="+scope]){
    const res=await get(suffix)
    assert.equal(res.status,200)
    assert.match(await res.text(),new RegExp("canvasScope\\s*=\\s*\""+scope+"\""))
  }
  assert.equal((await get("&expectedScope=bad")).status,403)
  assert.equal((await get("&thread="+randomUUID())).status,403)
  const board=async data=>(await post("board",data)).json()
  assert.deepEqual(await board(read),{revision:0,scope})
  assert.deepEqual(await board(save),{revision:1,scope})
  assert.equal((await post("board",save)).status,409)
  assert.deepEqual(await board(read),{revision:1,scope,snapshot:save.snapshot})
  assert.deepEqual(await board({...read,revision:1}),{revision:1,scope})
  assert.deepEqual(await board({...save,revision:1}),{revision:2,scope})
  assert.equal((await post("board",{...save,revision:1})).status,409)
  assert.equal((await post("runs",{action:"build"})).status,202)
  assert.deepEqual(effects,["insert","update","build"])
})

test("stale, missing, moved or transferred Tinker scopes cannot read, save, build or append",async()=>{
  for(const change of [
    ()=>({scope:undefined}), ()=>({scope:"a".repeat(64)}),
    f=>{f.conversation.project_id=null},
    f=>{f.conversation.owner_id=randomUUID()},
    f=>{f.ctx.workspaceId=randomUUID()},
    f=>{f.ctx.userId=randomUUID()},
    f=>{f.conversation.owner_id=f.ctx.userId=f.rows.workspaces[0].owner_id=randomUUID()},
    f=>{f.rows.conversations=[]},
  ]){
    const f=fixture()
    const patch=change(f)
    const expected=patch ? patch.scope??"" : f.scope
    assert.ok([403,404].includes((await f.get("&expectedScope="+expected)).status))
    for(const [route,payload] of [
      ["board",read],["board",save],["runs",{action:"build"}],["runs",{action:"commit"}],
      ["runs",{action:"receipt",approvalId:randomUUID()}],["runs",{action:"list",runId:randomUUID()}],
      ["turn",{prompt:"Build",reply:"Ready"}],["preview-check",{}],
    ]){
      const response=await f.post(route,{...payload,...patch})
      assert.ok([401,403].includes(response.status),route+" "+response.status)
    }
    assert.deepEqual(f.effects,[])
  }
})

test("a prior owner's persisted board cannot become a blank writable slot after transfer",async()=>{
  const f=fixture()
  assert.equal((await f.post("board",save)).status,200)
  const owner=randomUUID()
  f.rows.workspaces[0].owner_id=f.ctx.userId=f.conversation.owner_id=owner
  const scope=createHash("sha256").update(JSON.stringify(["tinker:v1",f.ctx.workspaceId,owner,
    f.conversation.id,f.conversation.project_id])).digest("hex")
  for(const payload of [read,save]){
    const response=await f.post("board",{...payload,scope})
    assert.equal(response.status,403)
    assert.deepEqual(await response.json(),{})
  }
  assert.deepEqual(f.effects,["insert"])
})

const tracker=(f,action)=>({action,canvasId:f.conversation.id,toolId:randomUUID(),revision:1,previous:null,budgetCents:25})
test("tracker actions require the current conversation even at the same saved revision",async()=>{
  for(const change of [
    ()=>({scope:undefined}),
    f=>{f.conversation.project_id=randomUUID()},
    f=>{f.conversation.owner_id=randomUUID()},
    f=>{f.ctx.userId=f.rows.workspaces[0].owner_id=f.conversation.owner_id=randomUUID()},
    f=>{f.rows.conversations=[]},
  ]){
    const f=fixture()
    const patch=change(f)
    for(const action of ["check","update","enable","pause","refresh","read"]){
      const response=await f.post("records",{...tracker(f,action),...patch})
      assert.equal(response.status,403,action)
    }
    assert.deepEqual(f.effects,[])
  }
})

test("the current owner retains tracker reads, updates and explicit checks",async()=>{
  for(const action of ["read","enable","refresh","pause","check","update"]){
    const f=fixture()
    const queued=["check","update"].includes(action)
    const result=await f.post("records",tracker(f,action))
    assert.equal(result.status,queued?202:200)
    assert.deepEqual(f.effects,["records",...(queued?["enqueue","scheduled"]:action==="read"?[]:[action])])
  }
})

test("standalone account and workspace changes isolate drafts and preserve the current account",async()=>{
  const f=fixture()
  const fromPage=async()=>{
    const page=await f.standalone()
    assert.equal(page.status,200)
    const token=(await page.text()).match(/const canvasScope="([a-f0-9]{64})"/)?.[1]
    assert.ok(token)
    const access=await f.standalone("?access=1")
    assert.equal(access.status,204)
    assert.equal(access.headers.get("X-Tinker-Scope"),token)
    return token
  }
  const initial=await fromPage()
  assert.notEqual(initial,f.scope)
  const owner=f.ctx.userId
  f.ctx.userId=f.rows.workspaces[0].owner_id=randomUUID()
  assert.notEqual(await fromPage(),initial)
  f.ctx.userId=f.rows.workspaces[0].owner_id=owner
  assert.equal(await fromPage(),initial)
  assert.notEqual(await fixture().standalone("?access=1").then(r=>r.headers.get("X-Tinker-Scope")),initial)
})

test("Agency review checks the current canvas before opening the publisher and retains the saved hash check",async()=>{
  const f=fixture()
  const runId=randomUUID()
  const standalone=(await f.standalone("?access=1")).headers.get("X-Tinker-Scope")
  for(const origin of [{},{conversationId:null,scope:standalone}]){
    const valid=await f.post("agency",{action:"review",runId,hash:"exact",...origin})
    assert.equal(valid.status,200)
    assert.equal((await valid.json()).connect,true)
    assert.equal((await f.post("agency",{action:"review",runId,hash:"other",...origin})).status,409)
  }
  assert.deepEqual(f.effects,Array(4).fill(["acquire","release"]).flat())
  f.effects.length=0
  f.conversation.project_id=randomUUID()
  for(const action of ["review","publish"]){
    assert.equal((await f.post("agency",{action,runId,hash:"exact"})).status,403)
    assert.equal((await f.post("agency",{action,runId,scope:undefined})).status,403)
  }
  f.ctx.userId=f.rows.workspaces[0].owner_id=randomUUID()
  assert.equal((await f.post("agency",{action:"publish",runId,conversationId:null,scope:standalone})).status,403)
  assert.deepEqual(f.effects,[])
})

test("Home and current Weekly reads succeed, partial or stale canvas bindings never load data",async()=>{
  for(const path of ["api/swarm/weekly","tinker/overview"]){
    const f=fixture()
    const thread={"X-Tinker-Thread":f.conversation.id}, scope={"X-Tinker-Scope":f.scope}
    const bound={...thread,...scope}
    for(const headers of [{},bound]){
      const res=await f.weekly(path,headers)
      assert.equal(res.status,200)
      assert.deepEqual((await res.json())[path==="tinker/overview"?"crew":"projects"],[])
    }
    f.effects.length=0
    const denied=async headers=>assert.ok([401,403].includes((await f.weekly(path,headers)).status))
    await denied(thread)
    await denied(scope)
    await denied({...thread,"X-Tinker-Scope":"a".repeat(64)})
    const project=f.conversation.project_id
    f.conversation.project_id=randomUUID()
    await denied(bound)
    f.conversation.project_id=project
    f.ctx.userId=f.rows.workspaces[0].owner_id=f.conversation.owner_id=randomUUID()
    await denied(bound)
    assert.deepEqual(f.effects,[])
  }
})
