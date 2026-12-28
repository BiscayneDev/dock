// Run with POSTGREST_BIN pointing at the local PostgREST binary. No hosted clients.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFileSync, mkdtempSync, rmSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, workspace, owner, peer, other, projects } from "./chief-fixture.mjs"

const evidence = {
  projectId: projects[0], title:"Require current workspace ownership for agent access",
  prUrl:"https://github.com/BiscayneDev/dock/pull/65", commit:"dfdcd5a07af1ba004063d199560d57ca5844c85a",
}

async function routes(state) {
  // Bundle the actual handlers, storage and token checks. All unrelated integrations are traps.
  const bundle = await build({
    stdin:{resolveDir:process.cwd(),contents:`
      export {POST as call} from "./app/api/mcp/route"
      export {GET as tasks} from "./app/api/tasks/route"
      export {GET as me} from "./app/api/agents/me/route"
      export {PATCH as patch, DELETE as remove} from "./app/api/tasks/[id]/route"
      export {POST as activate} from "./app/api/tasks/activate/route"
      export {POST as quote} from "./app/api/tasks/[id]/quote/route"`},
    bundle:true,platform:"node",format:"cjs",write:false,
    define:{"process.env.NEXT_PUBLIC_SUPABASE_URL":'"http://127.0.0.1"',"process.env.SUPABASE_SERVICE_ROLE_KEY":'"fixture"'},
    plugins:[{name:"local",setup(b){
      b.onResolve({filter:/^(next\/server|@\/lib\/)/},({path})=>
        /^@\/lib\/(mcp-protocol|agent-token-rules|agent-token-auth|tasks-store|external-report|external-report-store)$/.test(path)
          ? undefined : {path,namespace:"local"})
      b.onLoad({filter:/.*/,namespace:"local"},()=>({contents:"module.exports = adapters"}))
    }}],
  })
  const mod={exports:{}}
  const unexpected=()=>{state.effects++; throw Error("Unexpected side effect")}
  const adapters=new Proxy({
    NextResponse:Response, assistantContext:async()=>({workspaceId:state.workspace,supabase:state.session,userId:state.viewer,isOwner:true}),
    adminClient:()=>state.admin,
  },{get:(o,k)=>k==="__esModule"?true:o[k]??unexpected})
  new Function("module","require","adapters","process",bundle.outputFiles[0].text)(mod,createRequire(import.meta.url),adapters,
    {cwd:()=>process.cwd(),env:{NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1",SUPABASE_SERVICE_ROLE_KEY:"fixture"}})
  return mod.exports
}

test("owner report → one read-only Board card, with no worker or activity",async t=>{
  const dir=mkdtempSync("/tmp/dock-report-")
  const pg=await cluster(dir,t)
  const {db,session}=await startPostgrest(pg,t,async db=>{
    await prepare(db)
    for(const name of ["0013_knowledge","0020_workspace_agent_tokens","0023_tasks"])
      await db.query(readFileSync("db/migrations/"+name+".sql","utf8"))
    const policies=readFileSync("db/migrations/0022_workspace_members.sql","utf8")
    await db.query(policies.slice(policies.indexOf("-- knowledge_documents"),policies.indexOf("-- knowledge_flags")))
    await db.query(`alter table agents add column workspace_id uuid, add column display_name text,
      add column runtime_agent text, add column role text, add column config jsonb, add column created_at timestamptz;
      grant select on workspace_agent_tokens,agents,workspaces,projects,tasks to service_role;
      grant update(last_used_at) on workspace_agent_tokens to service_role;
      grant select,insert on knowledge_documents to service_role; grant select on knowledge_documents to authenticated`)
  })
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const state={admin:session("service_role",owner),workspace,viewer:owner,session:session("authenticated",owner),effects:0}
  const api=await routes(state)
  async function issue(scopes=["report"],creator=owner,prefix=scopes.includes("report")?"dock-report-v2_":"dock_"){
    const raw=prefix+randomBytes(32).toString("base64url")
    const hash=createHash("sha256").update(raw).digest("hex")
    const {rows:[{id}]}=await db.query(`insert into workspace_agent_tokens(workspace_id,created_by,label,scopes,token_hash)
      values($1,$2,'Studio',$3,$4) returning id`,[workspace,creator,scopes,hash])
    return {raw,id}
  }
  const client=await issue()
  const foreign=randomUUID()
  await db.query("insert into projects values ($1,$2,'Other workspace')",[foreign,other])
  const request=(body,c=client)=>new Request("http://localhost/api/mcp",{method:"POST",
    headers:{authorization:"Bearer "+c.raw},body:JSON.stringify(body)})
  const call=async(input=evidence,c=client,name="dock_report_pr")=>{
    const res=await api.call(request({id:1,jsonrpc:"2.0",method:"tools/call",params:{name,arguments:input}},c))
    if(res.status===401)return "denied"
    const {result}=await res.json()
    return result.isError?result.content[0].text:JSON.parse(result.content[0].text)
  }
  const reports=(scope=owner+":"+workspace)=>api.tasks(new Request("http://localhost/api/tasks?view=reports",
    {headers:{"X-Dock-Board-Scope":scope}}))
  const board=async()=>{const response=await reports();assert.equal(response.status,200);return (await response.json()).reports}
  assert.equal((await api.me(request({}))).status,401)
  assert.equal(await call(evidence,await issue(["report"],owner,"dock-report_")),"denied")
  assert.equal(await call(evidence,await issue(["report"],peer)),"denied")
  assert.equal(await call(evidence,await issue(["report","read"])),"denied")
  assert.match(await call(evidence,await issue(["read","file_run","approve"])),/scope/)
  for(const name of ["dock_today","dock_file_run","dock_submit_verification"])
    assert.match(await call({},client,name),/scope/)
  assert.match(await call({...evidence,projectId:randomUUID()}),/unavailable/)
  assert.match(await call({...evidence,projectId:foreign}),/unavailable/)
  const listed=await (await api.call(request({id:1,jsonrpc:"2.0",method:"tools/list"}))).json()
  assert.deepEqual(listed.result.tools.map(tool=>tool.name),["dock_report_pr"])
  assert.match(await call({...evidence,prUrl:"https://example.org/a/b/pull/1"}),/Expected/)
  assert.deepEqual(await board(),[])
  const pair=await Promise.all([call(),call()])
  assert.deepEqual(pair.map(r=>r.replay).sort(),[false,true])
  const again=await call()
  assert.equal(again.verification,"unverified")
  assert.equal(again.replay,true)
  assert.equal(again.reportId,pair[0].reportId)
  for(const patch of [{title:"Other"},{commit:"f".repeat(40)},{projectId:projects[1]}])
    assert.match(await call({...evidence,...patch}),/conflict/)
  assert.match(await call(evidence,await issue()),/conflict/)
  const cards=await board()
  assert.equal(cards.length,1)
  assert.equal(cards[0].evidence.commit,evidence.commit)
  assert.ok(!JSON.stringify(cards).includes(client.id) && !JSON.stringify(cards).includes("reporter"))
  assert.deepEqual(await (await api.tasks(new Request("http://localhost/api/tasks"))).json(),[])
  state.workspace=other
  assert.equal((await reports()).status,403)
  assert.deepEqual((await (await reports(owner+":"+other)).json()).reports,[])
  state.workspace=workspace
  state.viewer=peer
  state.session=session("authenticated",peer)
  assert.equal((await reports()).status,403)
  assert.deepEqual((await (await reports(peer+":"+workspace)).json()).reports,cards)
  state.viewer=owner
  state.session=session("authenticated",owner)
  const params={params:Promise.resolve({id:again.reportId})}
  for(const fn of [api.patch,api.remove,api.quote,api.activate]){
    const res=await fn(request({taskId:again.reportId,title:"Do not run",column:"planning",action:"approve"}),params)
    assert.ok([400,404].includes(res.status))
  }
  assert.deepEqual(await board(),cards)
  await db.query("update workspaces set owner_id=$1 where id=$2",[peer,workspace])
  assert.equal(await call(),"denied")
  await db.query("update workspaces set owner_id=$1 where id=$2",[owner,workspace])
  await db.query("update workspace_agent_tokens set revoked_at=now() where id=$1",[client.id])
  assert.equal(await call(),"denied")
  assert.equal(state.effects,0)
  assert.equal((await db.query("select * from task_runs")).rowCount,0)
  assert.equal((await db.query("select * from tasks")).rowCount,0)
  const docs=await db.query("select * from knowledge_documents")
  assert.equal(docs.rowCount,1)
  const doc=docs.rows[0]
  assert.equal(doc.trust_tier,"unverified")
  assert.equal(doc.type,"domain")
  assert.equal(doc.doc_id,again.reportId)
  assert.ok(!JSON.stringify([doc.title,doc.description,doc.body,doc.tags]).includes(evidence.title))
  await db.query("update knowledge_documents set frontmatter=jsonb_set(frontmatter,'{extensions,external_pr_v1,prUrl}',to_jsonb('https://other.invalid'::text))")
  assert.deepEqual(await board(),[])
  assert.match(await call(evidence,await issue()),/conflict/)
  assert.equal((await db.query("select frontmatter#>>'{extensions,external_pr_v1,prUrl}' as url from knowledge_documents")).rows[0].url,"https://other.invalid")
  const longName="𠮷".repeat(81)
  await db.query("update projects set name=$1 where id=$2",[longName,projects[0]])
  await call({...evidence,prUrl:"https://github.com/example/other/pull/12"},await issue())
  assert.equal((await board())[0].project,"𠮷".repeat(80))
  if(process.env.CHROME_PATH)await renderBoard(cards)
})

async function renderBoard(cards) {
  const mocks={
    "next/navigation":`const params=new URLSearchParams(location.search), router={refresh:()=>window.renderWork()}
      export const useSearchParams=()=>params,useRouter=()=>router,redirect=()=>{throw Error("redirect")}`,
    "next/link":"export default function Link({children}){return children}",
    "@/lib/tenancy":`export const sessionClient=async()=>({}),currentUser=async()=>({id:window.viewer}),
      loadWorkspaceId=async()=>{if(window.failLookup)throw Error("offline");return window.workspace}`,
    "@/lib/assistant-store":"export const assistantContext=async()=>null",
    "@/components/onboarding/LaunchCard":"export const consumeLaunchArrival=()=>null,clearLaunchArrival=()=>{},LaunchCard=()=>null",
    "@/components/work/BuilderReplay":"export default ()=>null",
  }
  for(const name of ["RunReceipt","WeeklyReview","SwarmPanel","VenturePnlStrip","VentureSwitcher","VenturePlaybook","IdeaWorkshopDrawer"])
    mocks["@/components/work/"+name]="export const "+name+"=()=>null"
  const {default: puppeteer}=await import("puppeteer-core")
  const bundle=await build({
    bundle:true,write:false,jsx:"automatic",define:{"process.env":"{}","process.env.NODE_ENV":'"production"'},
    plugins:[{name:"offline",setup(b){
      b.onResolve({filter:/.*/},({path})=>Object.hasOwn(mocks,path)?{path,namespace:"lab"}:undefined)
      b.onLoad({filter:/.*/,namespace:"lab"},({path})=>({contents:mocks[path]}))
    }}],
    stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
      import {createRoot} from "react-dom/client"
      import WorkPage from "./app/work/page"
      const root=createRoot(document.querySelector("main"))
      window.viewer="viewer";window.workspace="workspace"
      window.renderWork=async()=>root.render(await WorkPage({searchParams:Promise.resolve({tab:"board"})}))
      window.renderWork()`},
  })
  const dir=".next/static/chunks"
  const css=readdirSync(dir).filter(file=>file.endsWith(".css")).map(file=>readFileSync(dir+"/"+file,"utf8")).join("\n")
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage"]})
  try {
    const page=await browser.newPage()
    const errors=[]
    let stale=false
    page.on("pageerror",error=>errors.push(error.message))
    await page.setRequestInterception(true)
    page.on("request",r=>{
      if(r.url()==="http://127.0.0.1/work?tab=board")return r.respond({contentType:"text/html",body:"<main></main>"})
      if(r.method()!=="GET")errors.push(r.method())
      if(r.url()==="http://127.0.0.1/api/tasks?view=reports"){
        const scope=r.headers()["x-dock-board-scope"]
        if(!["viewer:workspace","viewer:B","other:B"].includes(scope))errors.push("scope")
        const reports=scope==="viewer:workspace"?cards:cards.map(card=>({...card,project:scope}))
        return r.respond({contentType:"application/json",body:JSON.stringify({scope:stale?"other:workspace":scope,reports})})
      }
      if(r.url()==="http://127.0.0.1/api/tasks")return r.respond({contentType:"application/json",body:"[]"})
      if(["/api/company/goals","/api/setup/status","/api/workspace","/api/ventures","/api/projects","/api/connect/readiness","/api/pnl"].includes(new URL(r.url()).pathname))
        return r.respond({contentType:"application/json",body:"[]"})
      return r.abort()
    })
    for(const [width,height] of [[890,620],[1160,760],[1440,900]]){
      stale=false
      await page.setViewport({width,height})
      await page.goto("http://127.0.0.1/work?tab=board")
      await page.addStyleTag({content:css})
      await page.addScriptTag({content:bundle.outputFiles[0].text})
      const selector="article a"
      await page.waitForSelector(selector,{timeout:3000}).catch(async err=>{throw Error([err.message,errors,await page.evaluate(()=>document.body.innerText.slice(0,280))].join(" "))})
      const text=await page.$eval("article",e=>e.innerText)
      for(const value of ["External report · Unverified","Studio","Partnerships",evidence.commit.slice(0,12)])assert.ok(text.includes(value))
      assert.equal(await page.$$eval("article button, article [draggable], article a",els=>els.length),1)
      assert.equal(await page.$eval(selector,e=>e.href),evidence.prUrl.toLowerCase())
      for(let i=0;i<20 && !await page.$eval(selector,e=>e===document.activeElement);i++)await page.keyboard.press("Tab")
      await page.waitForFunction(()=>{const a=document.querySelector("article a"),r=a.getBoundingClientRect()
        return a===document.activeElement && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && r.top>=0
      },{timeout:2000})
      const expectProject=async value=>{
        await page.waitForFunction(v=>document.querySelector("article")?.innerText.includes(v),{timeout:2500},value)
        assert.equal(await page.$$eval("article",els=>els.length),1)
      }
      await page.evaluate(()=>{window.workspace="B";return window.renderWork()})
      await expectProject("viewer:B")
      await page.evaluate(()=>{window.viewer="other";return window.renderWork()})
      await expectProject("other:B")
      await page.evaluate(()=>{window.failLookup=true;return window.renderWork()})
      await page.waitForFunction(()=>!document.querySelector("article") && document.body.innerText.includes("External reports unavailable"),{timeout:2000})
      await page.evaluate(()=>{window.failLookup=false;window.viewer="viewer";window.workspace="workspace";return window.renderWork()})
      await expectProject("Partnerships")
      // Simulate an old response that ignores cancellation and arrives
      // after the next owner check. It must not repopulate the Board.
      await page.evaluate(()=>{
        const real=window.fetch
        window.fetch=(url,options)=>{
          if(url!=="/api/tasks?view=reports")return real(url,options)
          window.fetch=real
          return new Promise(resolve=>{window.releaseOld=resolve})
        }
        window.dispatchEvent(new Event("focus"))
      })
      await page.evaluate(()=>{window.workspace="B";return window.renderWork()})
      await expectProject("viewer:B")
      await page.evaluate(async rows=>{
        window.releaseOld(Response.json({scope:"viewer:workspace",reports:rows}))
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      },cards)
      await expectProject("viewer:B")
      // A membership denial must request fresh server props without a navigation.
      await page.evaluate(()=>{
        window.workspace="workspace"
        const real=window.fetch
        window.fetch=(url,opts)=>{
          if(url!=="/api/tasks?view=reports")return real(url,opts)
          window.fetch=real
          return Promise.resolve(new Response(null,{status:403}))
        }
        window.dispatchEvent(new Event("focus"))
      })
      await expectProject("Partnerships")
      stale=true
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")))
      await page.waitForFunction(()=>!document.querySelector("article") && document.body.innerText.includes("External reports unavailable"),{timeout:2000})
      assert.equal(await page.$("article"),null)
    }
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}
