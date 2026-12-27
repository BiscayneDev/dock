// Desktop-only rendering of the real InboxClient. No live API, identity or action.
// Set CSS_ROOT to a production .next/static/chunks/ directory for layout checks.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { build } from "./agency/node_modules/esbuild/lib/main.js"
import puppeteer from "puppeteer-core"
import { DECISION_STATUSES, isDecided } from "../lib/decisions.ts"

const first="aa12f375-126b-4d6c-bfd9-8c66354a514b", second="bb12f375-126b-4d6c-bfd9-8c66354a514b"
const bundle=await build({
  bundle:true,write:false,jsx:"automatic",outfile:"test.js",
  define:{"process.env.NODE_ENV":'"production"'},
  plugins:[{name:"navigation",setup(b){
    b.onResolve({filter:/^next\/(navigation|link|dynamic)$/},({path})=>({path,namespace:"test"}))
    b.onLoad({filter:/.*/,namespace:"test"},({path})=>({contents:path==="next/dynamic"?
      "export default ()=>()=>null":`
      export const useRouter=()=>({}), useSearchParams=()=>new URLSearchParams(location.search)
      export default "a"
    `}))
  }}],
  stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
    import { createRoot } from "react-dom/client"
    import { InboxClient } from "./components/inbox/InboxClient"
    const root=createRoot(document.querySelector("main"))
    const first="${first}",second="${second}"
    const card=(id,title,status,scope)=>({
      type:"decision",kind:"approval",status,title,key:"decision:"+id,updatedAt:new Date().toISOString(),
      summary:"Partnership renewal",group:status==="pending"?"needs-you":"done",
      raw:{id,status,workspaceId:scope.split(":")[0],ownerId:scope.split(":")[1],verdicts:[]}
    })
    window.scope="workspace:founder"
    window.calls=[]
    window.pending=[]
    window.setInterval=fn=>{window.poll=fn;return 12}
    window.fetch=async (url,init={})=>{
      window.calls.push([url,init.method??"GET"])
      if(url==="/api/inbox?filter=all&q="){
        if(window.fail)return new Response(null,{status:503})
        const items=[card(second,"Unrelated","pending",window.scope)]
        if(window.live)items.push(card(first,"Waiting for approval","pending",window.scope))
        return Response.json({signedIn:true,items,counts:{},historyScope:window.scope,sources:{decisions:false}})
      }
      if(url.startsWith("/api/inbox?historicalDecision=")){
        const id=url.split("=")[1],scope=init.headers["X-Dock-Inbox-Scope"]
        // Deliberately ignore cancellation in the mock transport.
        return new Promise(resolve=>pending.push({signal:init.signal,reply:(title,status=200,patch={})=>{
          const item=card(id,title,"changes_requested",scope)
          item.runId="no-critique"
          item.artifactRef="github:pr:"+("x".repeat(250))
          item.raw.verdicts=[{id:"audit",decisionId:id,verdict:"request_changes",status:"changes_requested",
            note:"https://github.com/"+("x".repeat(270)),createdAt:item.updatedAt,artifactHash:"1".repeat(64)}]
          if("status" in patch)item.raw.status=patch.status
          resolve(Response.json({item:{...item,...patch},historyScope:scope},{status}))
        }}))
      }
      throw Error("Unexpected request")
    }
    window.show=target=>{
      history.replaceState(null,"","/inbox?d="+target)
      root.render(<InboxClient/>)
    }
    show(first)
  `},
})
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,
  args:["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]})
try {
  const page=await browser.newPage()
  const errors=[]
  page.on("pageerror",e=>errors.push(e.message))
  await page.setRequestInterception(true)
  page.on("request",r=>r.isNavigationRequest()?r.respond({contentType:"text/html",body:"<main></main>"}):r.abort())
  await page.goto("http://127.0.0.1/inbox?d="+first)
  page.setDefaultTimeout(8000)
  if(process.env.CSS_ROOT){
    const dir=process.env.CSS_ROOT
    const css=readdirSync(dir).filter(f=>f.endsWith(".css")).map(f=>readFileSync(join(dir,f),"utf8")).join("\n")
    assert.ok(css.includes("--dock-canvas"))
    await page.addStyleTag({content:css})
  }
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const see=text=>page.waitForFunction(s=>document.body.innerText.includes(s),{},text)
  const waiting=n=>page.waitForFunction(n=>pending.length===n,{},n)
  const card="[data-decision-id]"
  await waiting(1)
  await page.evaluate(()=>pending[0].reply("Fir history"))
  await see("Read only")
  await page.waitForFunction(()=>document.activeElement.dataset.decisionId)
  assert.equal(await page.$(card+" button, "+card+" a"),null)
  await page.keyboard.press("Tab")
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),"SUMMARY")
  await page.keyboard.press("Enter")
  await page.waitForSelector("details[open]")
  if(process.env.CSS_ROOT)for(const [width,height] of [[890,620],[1160,760],[1440,900]]){
    await page.setViewport({width,height})
    assert.equal(await page.evaluate(()=>{
      const el=document.querySelector("summary")
      el.scrollIntoView({block:"center"})
      const r=el.getBoundingClientRect()
      return document.documentElement.scrollWidth<=innerWidth && r.bottom<=innerHeight && r.top>=0 &&
        document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el
    }),true,"keyboard audit at "+width)
  }
  await page.evaluate(()=>poll())
  await waiting(2)
  await see("Refreshing history")
  await see("Fir history")
  assert.ok(await page.evaluate(()=>document.activeElement.matches("details[open] summary")))
  await page.evaluate(()=>pending[1].reply("Sensitive",503))
  await see("Could not load decision history")
  assert.equal(await page.$(card),null)
  await page.evaluate(()=>poll())
  await waiting(3)
  await page.evaluate(id=>show(id),second)
  await see("Unrelated")
  await page.waitForFunction(()=>pending[2].signal.aborted)
  await page.evaluate(()=>pending[2].reply("Late ID"))
  await page.evaluate(id=>show(id),first)
  await waiting(4)
  await page.evaluate(()=>{window.scope="other:user";return poll()})
  await waiting(5)
  await page.evaluate(()=>{pending[4].reply("New scope");pending[3].reply("Late account")})
  await see("New scope")
  assert.ok(await page.evaluate(()=>pending[3].signal.aborted))
  await page.evaluate(()=>poll())
  await waiting(6)
  await page.evaluate(()=>{window.live=true;return poll()})
  await see("Waiting for approval")
  await page.waitForFunction(()=>pending[5].signal.aborted)
  await page.evaluate(()=>pending[5].reply("Late poll"))
  await page.waitForFunction(()=>document.querySelector("[data-decision-id] button")?.textContent==="Approve")
  await page.evaluate(()=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Request changes").click())
  await page.waitForSelector("textarea")
  for(const target of ["bogus","",first+"&d="+second,"%20"+first]){
    await page.evaluate(id=>show(id),target)
    await see("unavailable")
    assert.equal(await page.$(card),null)
  }
  await page.evaluate(()=>{window.live=false;return poll()})
  await page.evaluate(id=>show(id),first)
  await waiting(7)
  await page.evaluate(()=>pending[6].reply("Denied",404))
  await see("unavailable")
  await page.evaluate(()=>poll())
  await waiting(8)
  await page.evaluate(()=>pending[7].reply("Restored"))
  await see("Restored")
  const refresh=async()=>{
    const next=await page.evaluate(()=>pending.length+1)
    await page.evaluate(()=>poll())
    await waiting(next)
  }
  const reply=patch=>page.evaluate(p=>pending.at(-1).reply("Confirmed "+p.status,200,p),patch)
  const noHint=()=>page.waitForFunction(()=>!document.body.innerText.includes("Refreshing history"))
  await page.focus("summary")
  await page.keyboard.press("Enter")
  for(const status of DECISION_STATUSES.filter(isDecided)){
    await refresh()
    await see("Refreshing history")
    assert.ok(await page.evaluate(()=>document.activeElement.matches("details[open] summary")))
    await reply({status})
    await see("Confirmed "+status)
    await noHint()
    assert.ok(await page.evaluate(()=>document.activeElement.matches("details[open] summary")))
  }
  await page.evaluate(()=>{window.scope="third:owner"})
  await refresh()
  await see("Loading decision history")
  assert.equal(await page.$(card),null)
  await noHint()
  await reply({status:"approved"})
  await see("Confirmed approved")
  for(const patch of [{status:"pending"},{status:"snoozed"},{status:"unknown"},{status:null},
    {raw:null},{title:{}},{artifactHash:{}},{raw:{id:first,workspaceId:"third",ownerId:"owner",
      status:"changes_requested",verdicts:[{decisionId:second}]}}]){
    await refresh()
    await see("Refreshing history")
    await reply(patch)
    await see("unavailable")
    assert.equal(await page.$(card),null)
    await refresh()
    await reply({status:"approved"})
    await see("Confirmed approved")
  }
  await page.focus('a[href="/inbox"]')
  await refresh()
  await reply({status:"approved"})
  await see("Confirmed approved")
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),"A")
  await page.evaluate(()=>{window.fail=true;return poll()})
  await page.waitForSelector('[role="alert"]')
  assert.equal(await page.$(card),null)
  const calls=await page.evaluate(()=>window.calls)
  assert.equal(calls.filter(([url])=>url.includes("historicalDecision")).length,33)
  assert.ok(calls.every(([url,method])=>method==="GET" && url.startsWith("/api/inbox?")))
  assert.deepEqual(errors,[])
  console.log("PASS seven settled statuses, malformed responses, refresh focus, audit keyboard, pending actions, malformed targets, denied/error, late ID/account/list, no other requests. Production CSS:",!!process.env.CSS_ROOT)
} finally { await browser.close() }
