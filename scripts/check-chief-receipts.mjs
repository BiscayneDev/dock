// Desktop components with a synthetic Work history, no provider or live credentials.
// Install scripts/agency dependencies, then set CHROME_PATH to local Chromium.
import { readdirSync, readFileSync } from "node:fs"
import assert from "node:assert/strict"
import puppeteer from "puppeteer-core"
import { build } from "./agency/node_modules/esbuild/lib/main.js"

const id = "fa7cce77-6709-45ab-aea3-f051726f3361"
const thread = "aee4ded6-29da-4063-aa5c-607ccbe5df14"
const bundle = await build({
  bundle:true, write:false, jsx:"automatic", outfile:"test.js",
  define:{"process.env.NODE_ENV":'"production"'},
  plugins:[{name:"navigation",setup(b){
    b.onResolve({filter:/^next\/(navigation|link)$/},({path})=>({path,namespace:"test"}))
    b.onLoad({filter:/.*/,namespace:"test"},()=>({contents:`
      export const useRouter=()=>({}),useSearchParams=()=>new URLSearchParams(location.search)
      export default "a"
    `}))
  }}],
  stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
    import { createRoot } from "react-dom/client"
    import { BriefCard } from "./components/assistant/BriefCard"
    import { toInitialMessages } from "./components/assistant/shared"
    import { SwarmPanel } from "./components/work/SwarmPanel"
    const id="${id}", conversationId="${thread}"
    const original={id,state:"proposed",agentKey:"growth",goal:"Follow up with Fir",assignments:[],
      deliverables:[],riskFlags:[],budgetCents:50,spentCents:0,runs:[],conversationId,projectName:"Partners",projectId:"partner"}
    const recent={...original,id:conversationId,projectId:"another",goal:"Unrelated proposal"}
    const root=createRoot(document.querySelector("main"))
    window.calls=[]
    window.receipts=0
    window.result=toInitialMessages({messages:[{id:"answer",role:"agent",agent:"growth",text:"Memo",
      meta:{kind:"result",briefId:id,runId:conversationId,status:"succeeded"}}]})[0].metadata
    window.fetch=async(url,opts={})=>{
      calls.push([url,opts.method??"GET"])
      if(url==="/api/swarm")return Response.json({briefs:[recent],workspaceId:"ws"})
      if(url==="/api/swarm?review="+id)return window.missing ? new Response(null,{status:404})
        : Response.json({briefs:[{...original,state:"cancelled"}],workspaceId:"ws"})
      if(url==="/api/briefs/"+id+"?progress=1")return window.offline ? new Response(null,{status:503})
        : Response.json({...original,...window.patch})
      return Response.json([])
    }
    window.render=mode=>root.render(mode==="card"?
      <BriefCard briefId={id} onSettled={()=>window.receipts++}/>:
      <SwarmPanel key={mode} reviewBriefId={id} focusBriefId={conversationId} activeProjectId="another"/>)
  `},
})
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH})
try {
  const page=await browser.newPage()
  await page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  page.on("request",q=>q.isNavigationRequest() ? q.respond({contentType:"text/html",body:"<main></main>"}) : q.abort())
  await page.goto("http://127.0.0.1/work?brief="+id)
  page.setDefaultTimeout(4500)
  // After next build, CHECK_LAYOUT=1 exercises the compact desktop widths with built CSS.
  const layout=process.env.CHECK_LAYOUT==="1"
  if(layout){
    const dir=".next/static/chunks/"
    const css=readdirSync(dir).filter(f=>f.endsWith(".css")).map(f=>readFileSync(dir+f,"utf8")).join("\n")
    assert.ok(css.includes("--dock-canvas"))
    await page.addStyleTag({content:css})
  }
  async function reachable(status,action){
    if(!layout)return
    for(const width of [890,1099,1100,1440]){
      await page.setViewport({width,height:width===890?620:760})
      const visible=await page.evaluate(([status,action])=>{
        const control=[...document.querySelectorAll("button,a")].find(el=>el.textContent.includes(action))
        if(!control || control.disabled || !document.body.innerText.includes(status))return false
        control.scrollIntoView({block:"center"})
        const r=control.getBoundingClientRect()
        return r.x>=0 && r.right<=innerWidth && r.y>=0 && r.bottom<=innerHeight &&
          control.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      },[status,action])
      assert.ok(visible,action+" at "+width)
    }
  }
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  await page.evaluate(()=>window.render("work"))
  await page.waitForFunction(()=>document.body.innerText.includes("Fir") || document.body.innerText.includes("Unrelated"))
  assert.doesNotMatch(await page.$eval("article",node=>node.innerText),/Unrelated/)
  assert.match(await page.$eval("article",node=>node.innerText),/Cancelled/i)
  await page.waitForSelector('a[href="/assistant?id='+thread+'"]')
  await page.evaluate(()=>{window.missing=true;window.render("missing")})
  await page.waitForFunction(()=>document.body.innerText.includes("unavailable"))
  assert.equal(await page.$("article"),null)
  await page.evaluate(()=>window.render("card"))
  const see=text=>page.waitForFunction(t=>document.body.innerText.includes(t),{},text)
  const focus=patch=>page.evaluate(value=>{window.patch=value;window.dispatchEvent(new Event("focus"))},patch)
  await see("Proposed")
  await reachable("Proposed","Approve in background")
  await focus({state:"approved",runId:null})
  await see("Resume approved handoff")
  await reachable("Resume approved handoff","Resume approved handoff")
  await focus({state:"running",progress:{steps:[],queued:true,meteredCostUsd:null}})
  await see("Queued")
  await see("Cost unavailable")
  await reachable("Cost unavailable","Inspect in Work")
  await page.evaluate(()=>{window.offline=true;window.dispatchEvent(new Event("focus"))})
  await see("Last known")
  await see("Queued")
  await page.evaluate(()=>{window.offline=false})
  await focus({state:"running",progress:{steps:[],awaitingApproval:true,decision:thread,meteredCostUsd:0.0123}})
  await see("Needs approval")
  await see("Metered samples · $0.0123")
  await reachable("Metered samples · $0.0123","Review in Inbox")
  await page.waitForSelector('a[href="/inbox?d='+thread+'"]')
  await focus({state:"cancelled"})
  await see("Cancelled")
  await reachable("Cancelled","Inspect in Work")
  await page.waitForFunction(()=>window.receipts===1)
  const {result,calls}=await page.evaluate(()=>({result:window.result,calls:window.calls}))
  assert.equal(result.briefId,id)
  assert.equal(result.runId,thread)
  assert.ok(!calls.some(([url])=>url==="/api/swarm"),"Playbook focus displaced pinned review")
  assert.ok(calls.every(([,method])=>method==="GET"))
  if(layout)console.log("PASS built CSS desktop controls at 890, 1099, 1100, 1440")
  console.log("PASS desktop Chief handoff, pinned Work review, return link, focus refresh, offline and cancellation")
} finally {await browser.close()}
