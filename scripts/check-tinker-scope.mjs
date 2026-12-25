// Desktop-only. All requests are intercepted before the first navigation.
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import puppeteer from "puppeteer-core"
import chromium from "@sparticuz/chromium"

const origin="https://dock.invalid"
const thread="243dee58-1000-4000-8000-000000000001"
const path="/tinker?thread="+thread
const owner="a".repeat(64), peer="b".repeat(64)
const note=text=>({items:[{kind:"note",name:"Thought",text,id:"12345678-1234-4234-8234-123456789abc",left:4,top:7,angle:-2,w:210,version:1}],lines:[]})
const key=scope=>"tinker-05/"+scope+"/sync"
const legacy="tinker-04/?thread="+thread
const canvas=readFileSync("app/tinker/canvas.html","utf8")
const sync=readFileSync("app/tinker/sync.mjs","utf8").replace("export function syncCanvas","function syncCanvas")
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||await chromium.executablePath(),args:["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]})
try{
  const page=await browser.newPage()
  await page.setViewport({width:1440,height:900})
  page.setDefaultTimeout(4500)
  page.setDefaultNavigationTimeout(20000)
  await page.setRequestInterception(true)
  const calls=[],errors=[]
  let scope=owner
  const pending=[]
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  async function next(action,body,status=200) {
    for(let i=0;i<100 && !pending.length;i++)await delay(25)
    const request=pending.shift()
    assert.ok(request,"Missing "+action+" request. Observed "+JSON.stringify(calls))
    const payload=JSON.parse(request.postData())
    assert.equal(payload.action,action)
    assert.equal(payload.conversationId,thread)
    assert.equal(payload.scope,scope)
    await request.respond({status,contentType:"application/json",body:JSON.stringify(body)})
    return payload
  }
  page.on("pageerror",e=>errors.push(e.message))
  page.on("request",req=>{
    const respond=body=>req.respond({status:200,contentType:"text/html",body})
    if(req.url()===origin+"/")return respond('<script>window.events=[];onmessage=e=>events.push(e.data)</script>')
    if(req.url().split("#")[0]===origin+"/tinker")return respond(canvas.replace("/*SCOPE*/null",()=>JSON.stringify(scope)))
    if(req.url()===origin+path)return respond(canvas.replace("/*BOARD*/",()=>sync).replace("/*SCOPE*/null",()=>JSON.stringify(scope)).replace("const queuedBuilds=0","const queuedBuilds=100"))
    if(req.url()===origin+"/tinker?access=1")return req.respond({status:204,headers:{"X-Tinker-Scope":scope}})
    if(req.url()===origin+"/tinker/board"){
      calls.push(JSON.parse(req.postData()))
      pending.push(req)
      return
    }
    if(req.method()!=="GET")errors.push("Unexpected mutation "+req.url())
    return req.abort()
  })
  await page.goto(origin)
  const cache=async(k,v)=>page.evaluate((name,entry)=>localStorage.setItem(name,JSON.stringify(entry)),k,v)
  await cache(legacy+"/sync",{revision:1,dirty:true,board:note("Prior owner private content")})
  await cache(legacy,note("Legacy private content"))
  const mount=async who=>{
    scope=who
    await page.evaluate(src=>new Promise(resolve=>{
      document.body.replaceChildren()
      window.events=[]
      const frame=document.createElement("iframe")
      frame.width=1370
      frame.height=825
      frame.onload=()=>resolve()
      frame.src=src
      document.body.append(frame)
    }),path)
    return page.frames().find(f=>f.url()===origin+path)
  }
  const notes=frame=>frame.$$eval("article.note textarea",els=>els.map(t=>t.value))
  const events=()=>page.evaluate(()=>window.events.map(d=>[d.event,d.text]))
  const post=(action,expected=scope)=>page.evaluate((action,scope,conversationId)=>{
    document.querySelector("iframe").contentWindow.postMessage({
      action,scope:action==="create"?scope:undefined,conversationId,id:"turn",agent:"vic",prompt:"Build a pipeline report",fresh:true
    },location.origin)
  },action,expected,thread)
  const synced=()=>page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.text==="Synced")&&events.some(e=>e.event==="ready"))
  const warn=()=>page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.warning))
  async function blocked(frame) {
    await post("hello")
    await post("create")
    await delay(150)
    assert.deepEqual(await notes(frame),[])
    assert.ok(!(await events()).some(([type])=>type==="ready"))
    assert.deepEqual(errors,[])
  }
  // Prove the original cache cannot trigger an editor or auto-save before a read.
  const first=await mount(owner)
  await blocked(first)
  if(process.env.TINKER_SCOPE_SHOT)await page.screenshot({path:process.env.TINKER_SCOPE_SHOT})
  await next("read",{scope,revision:1,snapshot:note("Owner board")})
  await synced()
  assert.deepEqual(await notes(first),["Owner board"])
  // Exercise the actual watcher with a sandboxed recipient and a transport
  // that completes even after cancellation, including a delayed JSON body.
  await first.evaluate(()=>{
    const original=window.fetch
    window.reads=[]
    window.received=[]
    window.fetch=(url,options)=>{
      if(!["/api/swarm/weekly","/tinker/overview"].includes(url))return original(url,options)
      return Promise.resolve({ok:true,status:200,json:()=>new Promise(resolve=>{
        window.reads.push({url,options,resolve})
      })})
    }
    const target=document.createElement("iframe")
    target.setAttribute("sandbox","allow-scripts")
    target.srcdoc="<script>onmessage=e=>parent.postMessage({weeklyTest:e.data},'*')<"+"/script>"
    window.addEventListener("message",e=>{
      if(e.source===target.contentWindow&&e.data?.weeklyTest)window.received.push(e.data.weeklyTest)
    })
    target.onload=()=>window.watchWeekly(target,{id:"test"})
    document.body.append(target)
  })
  await first.waitForFunction(()=>window.reads.length===2)
  const headers=await first.evaluate(()=>window.reads.map(r=>r.options.headers))
  for(const h of headers)assert.deepEqual(h,{"X-Tinker-Thread":thread,"X-Tinker-Scope":owner})
  await first.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))
  await page.waitForFunction(()=>events.some(e=>e.text==="Checking workspace…"))
  assert.ok(await first.evaluate(()=>window.reads.every(r=>r.options.signal.aborted)))
  await next("read",{scope,revision:1})
  await first.waitForFunction(()=>window.reads.length===4)
  await first.evaluate(()=>{
    window.reads.forEach(({resolve},i)=>{
      const name=i<2?"Outdated":"Current"
      resolve({name,projects:[{name,detail:"fixture"}]})
    })
  })
  await first.waitForFunction(()=>window.received.length>=2)
  const received=await first.evaluate(()=>window.received)
  assert.deepEqual(received.map(x=>x.action).sort(),["weekly-data","weekly-directory"])
  assert.ok(received.every(x=>JSON.stringify(x).includes("Current")&&!JSON.stringify(x).includes("Outdated")))
  console.log("PASS both Weekly reads carry the canvas context and ignore late bodies after a tab switch")
  await post("create",peer)
  await page.waitForFunction(()=>events.some(e=>e.event==="failed"&&e.id==="turn"))
  assert.deepEqual(errors,[])
  assert.equal(calls.length,2)
  console.log("PASS delayed read, no legacy restore, no early ready or build")

  // Revocation from either read must remove the visible canvas before the
  // next board poll. The sibling request must not repaint the denied view.
  await first.evaluate(()=>{
    window.fetch=async url=>url==="/tinker/overview"
      ? new Response(null,{status:403})
      : Response.json({projects:[]})
    window.weeklyAccess(false)
    window.weeklyAccess(true)
  })
  await page.waitForFunction(()=>events.some(e=>e.revoked))
  assert.equal(await first.evaluate(()=>document.body.childElementCount),0)
  console.log("PASS denied Weekly context immediately clears the visible canvas")

  // Both viewers have a board at revision 1 under the same thread URL.
  // The owner's unsaved copy must stay on this device until scope is confirmed.
  await cache(key(owner),{revision:1,dirty:true,board:note("Edited owner copy")})
  const second=await mount(peer)
  await blocked(second)
  await next("read",{scope,revision:1,snapshot:note("Peer board")})
  await synced()
  assert.deepEqual(await notes(second),["Peer board"])
  assert.equal(calls.length,3)

  for(const [body,status] of [[{},403],[{},404],[{scope:peer,revision:1,snapshot:note("Peer board")},200]]) {
    const denied=await mount(owner)
    await next("read",body,status)
    await warn()
    await blocked(denied)
  }
  assert.ok(calls.every(req=>req.action==="read"))
  console.log("PASS different viewer, forbidden, missing and mismatched scope without mutation")

  const returned=await mount(owner)
  await blocked(returned)
  await next("read",{scope,revision:1,snapshot:note("Owner board")})
  const saved=await next("save",{scope,revision:2})
  assert.equal(saved.revision,1)
  assert.equal(saved.snapshot.items[0].text,"Edited owner copy")
  await synced()
  assert.deepEqual(await notes(returned),["Edited owner copy"])
  if(process.env.TINKER_RESTORED_SHOT)await page.screenshot({path:process.env.TINKER_RESTORED_SHOT})
  console.log("PASS same viewer recovers scoped unsaved edit after authorization")

  await cache(key(owner),{revision:2,dirty:true,board:note("Conflicting edit")})
  const conflict=await mount(owner)
  await next("read",{scope,revision:3,snapshot:note("Cloud copy")})
  await page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.text==="Resolve changes"))
  await post("create")
  await post("sync")
  await conflict.waitForSelector("#useCloud",{visible:true})
  await conflict.click("#useCloud")
  await synced()
  assert.deepEqual(await notes(conflict),["Cloud copy"])
  assert.equal(calls.filter(req=>req.action==="save").length,1)
  assert.deepEqual(errors,[])
  console.log("PASS newer cloud revision requires explicit resolution without build or overwrite")

  // Change ownership without remounting the iframe. A failed recheck must
  // remove already rendered content and refuse subsequent hello/create.
  await page.evaluate(()=>{window.events=[]})
  await conflict.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))
  await page.waitForFunction(()=>events.some(e=>e.text==="Checking workspace…"))
  assert.ok(await conflict.evaluate(()=>document.body.inert))
  await next("read",{},403)
  await warn()
  await blocked(conflict)
  assert.equal(calls.filter(req=>req.action==="save").length,1)
  assert.equal(pending.length,0)
  console.log("PASS open editor is cleared on access loss, no subsequent action")
  // Exercise the standalone page under the same browser profile.
  const standalone=async(who,hash="")=>{
    scope=who
    await page.goto(origin)
    await page.goto(origin+"/tinker"+hash)
    return notes(page)
  }
  await cache("tinker-04/",note("Unscoped note"))
  assert.ok(!(await standalone(owner)).includes("Unscoped note"))
  await page.$eval("article.note textarea",el=>{
    el.value="Owner standalone draft"
    el.dispatchEvent(new Event("input",{bubbles:true}))
  })
  scope=peer
  const navigation=page.waitForNavigation()
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")))
  await navigation
  assert.ok(!(await notes(page)).includes("Owner standalone draft"))
  assert.ok(!(await standalone(peer)).includes("Owner standalone draft"))
  assert.deepEqual(await standalone(peer,"#snapshot-test"),[])
  assert.ok((await standalone(owner)).includes("Owner standalone draft"))
  assert.equal(calls.filter(req=>req.action==="save").length,1)
  console.log("PASS standalone viewer separation, session snapshot and owner recovery")
}finally{await browser.close()}
