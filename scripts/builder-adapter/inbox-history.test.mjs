import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, workspace, owner, peer, other } from "./chief-fixture.mjs"

async function inbox(state) {
  const bundle = await build({
    entryPoints:["app/api/inbox/route.ts"], bundle:true, platform:"node", format:"cjs", write:false,
    plugins:[{name:"local",setup(b){
      b.onResolve({filter:/^(next\/server|child_process|@\/lib\/(config|assistant-store|tenancy|google-connect-server|alerts|queue))$/},
        ({path})=>({path,namespace:"local"}))
      b.onLoad({filter:/.*/,namespace:"local"},()=>({contents:"module.exports = adapters"}))
    }}],
  })
  const mod={exports:{}}
  const unexpected=()=>{ state.unexpected++; throw Error("Unexpected adapter") }
  const adapters=new Proxy({
    NextResponse:Response, assistantContext:async()=>state.ctx, BIN:{}, GOG_ACCOUNT:"",
    listEventsForRuns:async()=>{state.events++;return []}, listAlerts:async()=>[],
    adminClient:()=>{state.advisory++;return null}, resolveWorkspaceGoogleAccessToken:async()=>null,
    execFile:unexpected,
  },{get:(o,k)=>k==="__esModule"?true:o[k]??unexpected})
  new Function("module","require","adapters",bundle.outputFiles[0].text)(mod,createRequire(import.meta.url),adapters)
  return mod.exports.GET
}

test("exact settled history is session scoped, outside both aggregate windows and read only",async t=>{
  process.env.VERCEL="1" // Disable local CLI advisory fallback in this test process.
  const dir=mkdtempSync("/tmp/dock-history-")
  const pg=await cluster(dir,t)
  const {db,session}=await startPostgrest(pg,t,async db=>{
    await prepare(db)
    const policies=readFileSync("db/migrations/0022_workspace_members.sql","utf8")
    await db.query(policies.slice(policies.indexOf("-- decisions\n"),policies.indexOf("-- knowledge_documents")))
    await db.query("grant update on decisions to authenticated")
  })
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const ctx=(userId=owner,role="owner")=>({workspaceId:workspace,userId,role,isOwner:true,supabase:session("authenticated",userId)})
  const state={ctx:ctx(),unexpected:0,events:0,advisory:0}
  const get=await inbox(state)
  t.mock.method(state.ctx.supabase,"from")
  async function insert(status,w=workspace,user=owner){
    const id=randomUUID()
    await db.query(`insert into decisions(id,workspace_id,owner_id,kind,title,artifact_hash,status,created_at)
      values($1,$2,$3,'approval','Fir renewal',repeat('a',64),$4,now()-interval '1 year')`,[id,w,user,status])
    return id
  }
  const id=await insert("approved")
  await db.query(`insert into decisions(workspace_id,owner_id,kind,title,artifact_hash,status,created_at)
    select $1,$2,'approval','Recent '||n,repeat('b',64),case when n<=201 then 'pending' else 'approved' end,
    now()-interval '1 day'+n*interval '1 second' from generate_series(1,401)n`,[workspace,owner])
  const list=await (await get(new Request("http://localhost/api/inbox?filter=all&q="))).json()
  assert.equal(list.items.filter(i=>i.type==="decision").length,400)
  assert.equal(list.items.some(i=>i.key==="decision:"+id),false)
  t.diagnostic("Baseline reproduced: 200 recent plus 200 pending missed the old decision")
  assert.equal(state.events,1)
  assert.equal(state.advisory,1)
  const request=(value,scope=list.historyScope)=>get(new Request("http://localhost/api/inbox?historicalDecision="+value,
    {headers:{"X-Dock-Inbox-Scope":scope}}))
  assert.equal(list.historyScope,workspace+":"+owner)
  const hiddenOwner=await insert("answered",workspace,peer)
  const foreign=await insert("approved",other)
  const pending=await insert("pending")
  const late=await insert("pending")
  await db.query("update decisions set expires_at=now()-interval '1 hour' where id=$1",[late])
  await db.query(`insert into decision_verdicts(decision_id,workspace_id,verdict,status,artifact_hash,note)
    values($1,$2,'approve','approved',repeat('a',64),'Scoped'),
          ($1,$3,'approve','approved',repeat('a',64),'Other workspace'),
          ($4,$2,'answer','answered',repeat('a',64),'Other decision')`,[id,workspace,other,hiddenOwner])
  // The session can see both workspaces and a peer's row. Filters must do real work.
  const caller=state.ctx.supabase
  assert.equal((await caller.from("decision_verdicts").select("id")).data.length,3)
  assert.equal((await caller.from("decisions").select("id").in("id",[foreign,hiddenOwner])).data.length,2)
  caller.from.mock.resetCalls()
  const methods=[]
  const original=caller.rest.fetch
  caller.rest.fetch=(url,init)=>{
    methods.push(init.method)
    return original(url,init)
  }
  async function read(value,status=200,scope){
    const res=await request(value,scope)
    assert.equal(res.status,status)
    assert.equal(res.headers.get("cache-control"),"private, no-store")
    const json=await res.json()
    if(status!==200) assert.deepEqual(json,{item:null})
    else assert.equal(json.historyScope,list.historyScope)
    return json.item
  }
  const item=await read(id)
  assert.equal(item.raw.id,id)
  assert.equal(item.key,"decision:"+id)
  assert.deepEqual(item.raw.verdicts.map(v=>v.note),["Scoped"])
  for(const status of ["changes_requested","answered","expired","edited_accepted","reassigned","escalated"]){
    assert.equal((await read(await insert(status))).status,status)
  }
  for(const target of [pending,late,await insert("snoozed"),hiddenOwner,foreign,randomUUID()])await read(target,404)
  assert.equal(caller.from.mock.calls.length,13)
  assert.ok(caller.from.mock.calls.every(c=>c.arguments[0]==="decisions"))
  assert.deepEqual(methods,Array(13).fill("GET"))
  for(const target of ["", "bogus", "%20"+id, id+"&historicalDecision="+id])await read(target,404)
  await read(id,404,other+":"+owner)
  assert.equal(caller.from.mock.calls.length,13)
  state.ctx=ctx(peer,"member") // Instance-owner UI flag is deliberately true.
  await read(hiddenOwner,404,workspace+":"+peer)
  state.ctx=ctx(owner,"admin")
  await read(id,404)
  state.ctx=null
  await read(id,404)
  state.ctx=ctx()
  state.ctx.supabase.from=()=>{throw Error("private database error")}
  await read(id,503)
  assert.deepEqual((await db.query("select status from decisions where id=$1",[late])).rows,[{status:"pending"}])
  assert.equal(state.events,1)
  assert.equal(state.advisory,1)
  assert.equal(state.unexpected,0)
})
