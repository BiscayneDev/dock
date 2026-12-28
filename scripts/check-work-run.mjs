// Exercise Work and its GET handler in Chromium. Only session, DB and unrelated page modules are replaced.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { build } from "./agency/node_modules/esbuild/lib/main.js"
import puppeteer from "puppeteer-core"

const id = "ba42480f-617b-4255-8d98-201463cc979a"
const id2 = "ba42480f-617b-4255-8d98-201463cc979b"
const conversation = "ba42480f-617b-4255-8d98-201463cc979c"
const decision = "ba42480f-617b-4255-8d98-201463cc979d"
const mocks = {
  "next/server": "export const NextResponse = Response",
  "next/navigation": "export function redirect(){throw Error('redirect')}",
  "@/lib/tenancy": `export const sessionClient=async()=>({}), currentUser=async()=>({id:window.session?.userId}),
    loadWorkspaceId=async()=>window.session?.workspaceId, adminClient=()=>{throw Error('admin')}, agentTokenWorkspace=adminClient`,
  "@/lib/agent-auth": "export const agentTokenAuthorized=()=>{throw Error('bearer fallback')}",
  "@/lib/assistant-store": `export const assistantContext=async()=>window.session,
    isUuid=id=>/^[0-9a-f-]{36}$/.test(id),
    getAssistantConversation=async(ctx,id)=>ctx===window.session && id==='${conversation}' ? window.conversation : null`,
  "@/lib/queue": `export const getRun=async(client,id)=>{
    if(client!==window.session.supabase || !['${id}','${id2}'].includes(id))throw Error('wrong query')
    const row=id==='${id}'?window.row:window.row2
    if (row==="fault") throw Error("PRIVATE DB failure")
    if(window.transfer)window.canonical="replacement"
    return row
  }, listEvents=()=>{throw Error('unexpected events')}`,
  "./WorkClient": "export default ()=> 'Regular Work'",
  "@/components/work/BuilderReplay": "export default ()=> null",
}
const bundle=await build({
  bundle:true, write:false, jsx:"automatic", define:{"process.env.DOCK_BUILDER_REPLAY":"undefined","process.env.NODE_ENV":'"production"'},
  plugins:[{name:"offline",setup(b){
    b.onResolve({filter:/.*/},({path})=>Object.hasOwn(mocks,path)?{path,namespace:"lab"}:undefined)
    b.onLoad({filter:/.*/,namespace:"lab"},({path})=>({contents:mocks[path]}))
  }}],
  stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
    import {createRoot} from "react-dom/client"
    import WorkPage from "./app/work/page"
    import {GET} from "./app/api/runs/[id]/route"
    window.db={
      from(table){
        if(table==="decisions"){
          const fields={}
          const query={
            select:()=>query,
            eq:(key,value)=>{fields[key]=value;return query},
            limit:async limit=>{
              if(limit!==2 || fields.workspace_id!==window.session.workspaceId || fields.owner_id!==window.session.userId ||
                fields.status!=="pending" || !["${id}","${id2}"].includes(fields.requested_by_run))throw Error("wrong decisions query")
              return {data:window.decisionRows??[],error:window.decisionFault}
            }
          }
          return query
        }
        if(table!=="workspaces")throw Error("unexpected table")
        return { select:()=>({eq:(field,id)=>({maybeSingle:async()=>{
          if(field!=="id" || id!==window.session.workspaceId)throw Error("wrong workspace")
          return {data:{id,owner_id:window.canonical??window.session.userId},error:window.dbError}
        }})})}
      }
    }
    window.session={supabase:db,role:"owner",workspaceId:"ws",userId:"owner"}
    window.row={id:"${id}",ownerId:"owner",workspaceId:"ws",projectId:null,agentKey:"vic",status:"queued",
      budgetCents:100,spentCents:0,payload:{prompt:"Review patch",connector:"PRIVATE"},output:null}
    window.lookup=async(headers)=>GET(new Request(new URL("/api/runs/${id}?view=work",location.href),{headers}),{params:Promise.resolve({id:"${id}"})})
    window.calls=[]
    window.fetch=async(path,opts)=>{
      if((opts.method && opts.method!=="GET") || opts.redirect!=="manual")throw Error("unexpected mutation or redirect policy")
      window.calls.push(path)
      const response=await GET(new Request(new URL(path,location.href),{headers:opts.headers}),{params:Promise.resolve({id:path.split("?")[0].split("/").pop()})})
      window.last={status:response.status,body:await response.clone().text()}
      await new Promise(resolve=>window.release=resolve)
      return window.wrongScope ? Response.json({...await response.json(),scope:"wrong"}) : response
    }
    const root=createRoot(document.querySelector("main"))
    window.openRun=async run=>root.render(await WorkPage({searchParams:Promise.resolve({run})}))
    openRun(new URLSearchParams(location.search).get("run"))
  `},
})
const cssDir=".next/static/chunks"
const css=readdirSync(cssDir).filter(f=>f.endsWith(".css")).map(f=>readFileSync(cssDir+"/"+f,"utf8")).join("\n")
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage"]})
try {
  const page=await browser.newPage()
  const errors=[]
  page.on("pageerror",e=>errors.push(e.message))
  await page.setRequestInterception(true)
  page.on("request",r=>r.isNavigationRequest() && r.url().startsWith("http://127.0.0.1/work") ?
    r.respond({contentType:"text/html",body:"<!doctype html><meta charset=utf-8><main></main>"}) : r.abort())
  const show=async text=>page.waitForFunction(t=>document.body.innerText.includes(t),{timeout:5000},text)
  const start=async()=>{
    await page.addStyleTag({content:css})
    await page.addScriptTag({content:bundle.outputFiles[0].text})
    await show("Loading run")
    await page.waitForFunction(()=>window.release)
  }
  await page.goto("http://127.0.0.1/work?run="+id)
  await start()
  assert.deepEqual(await page.evaluate(()=>calls),["/api/runs/"+id+"?view=work"])
  assert.doesNotMatch(await page.evaluate(()=>window.last.body),/PRIVATE|ownerId|workspaceId|events/)
  await page.evaluate(()=>release())
  await show("Chief · queued")
  await show("No saved output")
  await show("Review patch")
  await Promise.all([page.waitForNavigation(),page.click("nav a:last-child")])
  await start()
  await page.evaluate(()=>release())
  await show(id)
  const denied="Run unavailable in this workspace."
  // A server refresh at the very same URL must discard both resolved and in-flight A data.
  for(const change of [{userId:"another"},{workspaceId:"elsewhere"}]){
    for(const pending of [false,true]){
      await page.evaluate(async ()=>{
        await openRun(undefined)
        window.release=null
        window.row.output="Private answer"
        window.original=window.session
      })
      await show("Regular Work")
      await page.evaluate(id=>openRun(id),id)
      await page.waitForFunction(()=>window.release)
      if(!pending){
        await page.evaluate(()=>release())
        await show("Private answer")
      }
      await page.evaluate(async ({id,change})=>{
        window.oldRelease=window.release
        window.release=null
        window.session={...original,...change}
        await openRun(id)
      },{id,change})
      await page.waitForFunction(()=>window.release)
      await page.evaluate(()=>oldRelease())
      await show("Loading run")
      assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/Private answer|Review patch/)
      await page.evaluate(()=>release())
      await show(denied)
      assert.doesNotMatch(await page.evaluate(()=>document.body.innerText+last.body),/Private answer|Review patch/)
      await page.evaluate(()=>{window.session=original;window.row.output=null})
    }
  }
  await page.evaluate(async id=>{
    window.release=null
    window.wrongScope=true
    await openRun(id)
  },id)
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>release())
  await show(denied)
  await page.evaluate(()=>{window.wrongScope=false})
  for(const fault of ["member","signed-out","stale-owner","lookup-error","missing-scope","wrong-scope"]){
    const result=await page.evaluate(async ({fault,id})=>{
      const before=calls.length
      if(fault==="member")window.session={...original,role:"member"}
      if(fault==="signed-out")window.session=null
      if(fault==="stale-owner")window.canonical="replacement"
      if(fault==="lookup-error")window.dbError={message:"failed"}
      if(!fault.includes("scope")) await openRun(id)
      const response=await lookup(fault==="missing-scope"?{}:{"X-Dock-Run-Scope":fault==="wrong-scope"?"other":"owner:ws:owner:"+id})
      window.session=original
      window.canonical=null
      window.dbError=null
      return [response.status,await response.text(),calls.length-before]
    },{fault,id})
    assert.deepEqual(result,[404,'{"error":"Run not found"}',0],fault)
    await show(denied)
  }
  const count=await page.evaluate(()=>calls.length)
  for(const invalid of [[id,id], "bad", " "+id]){
    await page.evaluate(value=>openRun(value),invalid)
    await show(denied)
  }
  assert.equal(await page.evaluate(()=>calls.length),count)
  for(const fault of ["workspaceId","ownerId","id","missing","fault","transfer","success"]){
    await page.evaluate(async ({fault,id})=>{
      window.release=null
      const session=window.session, row=window.row
      window.transfer=fault==="transfer"
      window.row=fault==="fault"?"fault":fault==="missing"?null:{...row,status:"succeeded",output:"Verified <script>alert(1)</script>"+"x".repeat(200),[fault]:"other"}
      window.restore=()=>{window.session=session;window.row=row;window.transfer=false;window.canonical=null}
      await openRun(id)
    },{fault,id})
    await page.waitForFunction(()=>window.release)
    await page.evaluate(()=>release())
    if(fault==="success")break
    await show(fault==="fault"?"Could not load this run":denied)
    assert.equal(await page.evaluate(()=>window.last.status),fault==="fault"?500:404)
    assert.doesNotMatch(await page.evaluate(()=>window.last.body+document.body.innerText),/Verified|Review patch/)
    await page.evaluate(()=>{window.restore();return openRun("invalid")})
    await page.waitForFunction(()=>!document.querySelector("nav a:last-child[href*='run=']"))
  }
  await show("Chief · succeeded")
  await show("Verified")
  for(const [width,height] of [[890,620],[1160,760],[1440,900]]){
    await page.setViewport({width,height})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await page.evaluate(()=>openRun(undefined))
  await show("Regular Work")
  await page.evaluate(async id=>{
    window.release=null
    window.row={...window.row,status:"pending_review",spentCents:null,output:null}
    await openRun(id)
  },id)
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>release())
  await show("Chief · Unknown")
  await show("Recorded spend Unknown")
  await page.evaluate(()=>openRun(undefined))
  await show("Regular Work")
  await page.evaluate(async id=>{window.release=null;await openRun(id)},id)
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>openRun("invalid"))
  await show(denied)
  await page.evaluate(()=>release())
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/Review patch/)
  // Follow real WorkPage -> RunReceipt -> GET across exact run lifecycle and transport interruption.
  await page.evaluate(async ({id,id2,conversation,decision})=>{
    window.release=null
    window.row={id,ownerId:"owner",workspaceId:"ws",projectId:null,agentKey:"vic",
      status:"queued",attempts:0,error:null,budgetCents:100,spentCents:0,payload:{prompt:"Follow first request",conversationId:conversation},output:null}
    window.row2={...window.row,id:id2,payload:{prompt:"Follow second request"},status:"queued"}
    window.conversation={id:conversation,owned:true,agent:"vic",projectId:null}
    window.decisionRows=[{id:decision,workspace_id:"ws",owner_id:"owner",requested_by_run:id,status:"pending",expires_at:null}]
    await openRun(id)
  },{id,id2,conversation,decision})
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>{release();window.release=null})
  await show("Follow first request")
  await show("Checking for updates")
  assert.equal(await page.$eval('a[href^="/assistant?id="]',a=>a.getAttribute("href")),"/assistant?id="+conversation)
  assert.equal(await page.$eval('a[href^="/inbox?d="]',a=>a.getAttribute("href")),"/inbox?d="+decision)
  await page.evaluate(()=>{window.row={...window.row,status:"running",output:"First saved draft"};window.conversation.projectId="other";window.decisionRows.push({...window.decisionRows[0]})})
  await page.waitForFunction(()=>window.release,{timeout:7000})
  await page.evaluate(()=>{release();window.release=null})
  await show("First saved draft")
  assert.equal(await page.$('a[href^="/assistant?id="]'),null)
  assert.equal(await page.$('a[href^="/inbox?d="]'),null)
  await page.evaluate(()=>{window.goodRow=window.row;window.row="fault"})
  await page.waitForFunction(()=>window.release,{timeout:7000})
  await page.evaluate(()=>{release();window.release=null})
  await show("Last known · Chief · running")
  await show("Showing the last known snapshot")
  await show("First saved draft")
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/PRIVATE DB failure/)
  // Leave a recovery response for A in flight. A late result must not populate B.
  await page.evaluate(()=>{window.row={...window.goodRow,output:"Late first draft"}})
  await page.waitForFunction(()=>window.release,{timeout:11000})
  await page.evaluate(async id2=>{window.late=window.release;window.release=null;await openRun(id2)},id2)
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>{late();release();window.release=null})
  await show("Follow second request")
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/First saved draft|Late first draft|Follow first request/)
  // Second run reaches approval and then terminal; exact decision must match second ID.
  await page.evaluate(({decision,id2})=>{window.row2.status="awaiting_approval";window.decisionRows=[{id:decision,workspace_id:"ws",owner_id:"owner",requested_by_run:id2,status:"pending",expires_at:null}]},{decision,id2})
  await page.waitForFunction(()=>window.release,{timeout:7000})
  await page.evaluate(()=>{release();window.release=null})
  await show("Waiting for a decision")
  assert.equal(await page.$eval('a[href^="/inbox?d="]',a=>a.getAttribute("href")),"/inbox?d="+decision)
  await page.evaluate(()=>{window.row2.status="succeeded";window.row2.output="Second result";window.decisionRows=[]})
  await page.waitForFunction(()=>window.release,{timeout:7000})
  await page.evaluate(()=>{release();window.release=null})
  await show("Second result")
  assert.equal(await page.$('a[href^="/inbox?d="]'),null)
  const terminalCalls=await page.evaluate(()=>calls.length)
  await new Promise(resolve=>setTimeout(resolve,4500))
  assert.equal(await page.evaluate(()=>calls.length),terminalCalls)
  // Owner/permission loss during an active poll clears already-rendered private data.
  await page.evaluate(async id=>{window.release=null;window.row={...window.goodRow,status:"running"};await openRun(id)},id)
  await page.waitForFunction(()=>window.release)
  await page.evaluate(()=>{release();window.release=null})
  await show("First saved draft")
  await page.evaluate(()=>window.canonical="replacement")
  await page.waitForFunction(()=>window.release,{timeout:7000})
  await page.evaluate(()=>{release();window.release=null})
  await show(denied)
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/First saved draft|Follow first request/)
  assert.deepEqual(errors,[])
  console.log("Work exact-run desktop checks passed, including live follow-through, interruption, two runs, exact links and terminal stop")
} finally {await browser.close()}
