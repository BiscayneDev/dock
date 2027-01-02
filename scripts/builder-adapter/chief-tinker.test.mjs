// Use the partial Next /assistant lab on loopback. No auth, database or model services.
import test from "node:test"
import assert from "node:assert/strict"
import {trackerDocument} from "../../lib/tinker/tracker.ts"
import {validBoard} from "../../lib/tinker/board.ts"
import {checkedDocument} from "../../lib/tinker/validate.ts"
import {createHash} from "node:crypto"
import {readFileSync} from "node:fs"
import {setTimeout as delay} from "node:timers/promises"
import puppeteer from "puppeteer-core"
import {dinner} from "./dinner-fixture.mjs"

const origin="http://127.0.0.1:3457"
const id="ec74df63-7920-4d60-aa23-336e20733b91"
const projectId="0f42e590-018d-49ec-aaf4-58efece28375"
const workspaceId="01ff86cb-0e89-47cf-8979-5d53144331ea"
const viewerId="828edd56-e931-4265-8997-fe2b44334faf"
const scope=createHash("sha256").update(JSON.stringify(["tinker:v1",workspaceId,viewerId,id,projectId])).digest("hex")
const draftScope={mode:"hosted",workspaceId,userId:viewerId,projectId,conversationId:id,agent:"vic"}
const summary={id,agent:"vic",projectId,projectName:"Kestrel",editable:true,title:"Paper samples",updatedAt:"2026-03-01T12:00:00Z",latestPreview:""}
const message={id:"c176be64-c9cc-429e-afcf-a3ef6f86f839",agent:"vic",role:"assistant",text:"Compare paper samples on Friday.",createdAt:summary.updatedAt}
const canvas=readFileSync("app/tinker/canvas.html","utf8")
  .replace("/*BOARD*/",()=>readFileSync("app/tinker/sync.mjs","utf8").replace("export function syncCanvas","function syncCanvas"))
  .replace("/*SCOPE*/null",JSON.stringify(scope))
  .replace("const queuedBuilds=0","const queuedBuilds=100")
const board=text=>({items:[{kind:"note",name:"Thought",text,id:"a1b2c3d4-1111-4222-a333-000000000001",left:4,top:7,angle:0,w:220,version:1}],lines:[]})
const cacheKey="tinker-05/"+scope+"/sync"

function serveChief(q,messages,thread=summary){
  const url=new URL(q.url()),path=url.pathname
  if(url.origin!==origin)return q.abort()
  const json=(body,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(body)})
  if(q.method()==="HEAD")return q.respond({status:204})
  if(q.method()==="GET"){
    if(path==="/api/workspace")return json({viewerId,workspaceId,projects:[{id:projectId,name:"Kestrel"}],
      chief:{id:"chief",runtimeAgent:"vic",displayName:"Chief",role:"Chief of Staff"}})
    if(path==="/api/conversations")return json([thread])
    if(path==="/api/conversations/"+id)return json({...thread,messages,draftScope})
    if(path==="/api/models")return json({providers:[],defaultModel:null})
    if(path==="/api/approvals")return json({cards:[]})
    if(path==="/api/setup/status")return json({userName:"Alex"})
    if(path==="/api/swarm/weekly")return json({projects:[]})
    if(path==="/tinker/overview")return json({crew:[]})
    if(path==="/tinker"){
      if(url.searchParams.get("access")==="1")return q.respond({status:204})
      assert.equal(url.searchParams.get("thread"),id)
      assert.equal(url.searchParams.get("expectedScope"),scope)
      return q.respond({status:200,contentType:"text/html",body:canvas})
    }
    if(path.startsWith("/api/")||path.startsWith("/tinker/"))return json([])
    return q.continue()
  }
  return q.abort()
}

test("Chief ↔ Tinker preserves unsent text and requires a scoped synced board before sending",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(8500)
  await page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  const errors=[],calls=[]
  const delayed=Promise.withResolvers(),pending=Promise.withResolvers()
  let mode="denied",conflicted=false
  async function handle(q){
    const url=new URL(q.url()),path=url.pathname
    if(q.method()!=="POST" || url.origin!==origin)return serveChief(q,[message])
    const json=(body,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(body)})
    assert.equal(q.method(),"POST")
    const body=JSON.parse(q.postData())
    calls.push([path,body.action])
    assert.equal(body.scope,scope)
    if(path==="/tinker/records"){
      assert.equal(body.canvasId,id)
      assert.equal(body.toolId,board("").items[0].id)
      if(body.action==="read")return json({tool:{weekly:true,count:2,revision:4}})
      assert.equal(body.action,"enable")
      assert.equal(body.revision,4)
      mode="moved"
      return json({},403)
    }
    assert.equal(body.conversationId,id)
    if(path==="/tinker/board"){
      if(mode==="moved")return json({},403)
      if(mode==="tracker"){
        const snapshot=board("")
        Object.assign(snapshot.items[0],{kind:"html",html:'<meta name="dock-tracker" content="1"><p>Test tracker</p>'})
        return json({scope,revision:4,snapshot})
      }
      if(mode==="denied"){
        assert.equal(body.action,"read")
        pending.resolve()
        await delayed.promise
        return json({},403)
      }
      if(mode==="transient")return json({},503)
      if(mode==="conflict"){
        if(body.action==="save"){
          assert.equal(body.revision,1)
          assert.equal(body.snapshot.items[0].text,"Local note")
          conflicted=true
          return json({},409)
        }
        return json({scope,revision:conflicted?2:1,snapshot:board(conflicted?"Remote edit":"Original note")})
      }
      assert.equal(body.action,"read")
      return json({scope,revision:0})
    }
    assert.equal(path,"/tinker/runs")
    assert.equal(body.action,"prepare")
    assert.equal(body.prompt,prompt)
    return json({},503)
  }
  page.on("pageerror",e=>errors.push(e.message))
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  const chat='textarea[placeholder^="Message"]',sketch='textarea[aria-label="Tinker message"]'
  const send='button[aria-label="Send to Tinker"]'
  const draft="Keep my paper comparison private."
  const prompt="Build a paper sample tracker."
  const toggle=async name=>{
    const button=await page.waitForFunction(label=>[...document.querySelectorAll('[aria-label="Conversation mode"] button')].find(b=>b.innerText.trim()===label),{},name)
    await button.asElement().click()
  }
  const expectText=(selector,text)=>page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},selector,text)
  const status=text=>page.waitForFunction(label=>document.body.innerText.includes(label),{},text)
  async function proof(name){
    if(process.env.TINKER_PROOF)await page.screenshot({path:process.env.TINKER_PROOF+"/tinker-"+name+".png"})
  }
  async function back(){
    await toggle("Chat")
    await expectText(chat,draft)
    await page.waitForSelector('iframe[title="Tinker artifact"]',{hidden:true})
    assert.equal(page.url(),origin+"/assistant?id="+id)
  }
  async function blocked(){
    assert.equal(await page.$eval(send,b=>b.disabled),true)
    await page.$eval(sketch,el=>el.form.requestSubmit())
    await delay(130)
    await expectText(sketch,prompt)
    assert.equal(calls.some(([p])=>p!=="/tinker/board"),false)
  }
  try{
    await page.goto(origin+"/assistant?id="+id)
    await page.waitForSelector(chat)
    await page.focus(chat)
    await page.keyboard.sendCharacter(draft)
    await toggle("Tinker")
    await page.waitForSelector(sketch)
    await page.focus(sketch)
    await page.keyboard.sendCharacter(prompt)
    await Promise.race([pending.promise,delay(5000,null,{ref:false}).then(()=>assert.fail("No initial board request"))])
    await blocked()
    await proof("pending")
    delayed.resolve()
    await status("Access changed")
    await blocked()
    await back()
    await proof("return")
    mode="conflict"
    await page.evaluate((k,snapshot)=>localStorage.setItem(k,JSON.stringify({revision:1,dirty:true,board:snapshot})),cacheKey,board("Local note"))
    await toggle("Tinker")
    await status("Resolve changes")
    await proof("conflict")
    await blocked()
    await back()
    assert.equal(conflicted,true)
    assert.equal(calls.filter(([,a])=>a==="save").length,1)
    mode="ready"
    await page.evaluate(k=>localStorage.removeItem(k),cacheKey)
    await toggle("Tinker")
    await status("Synced")
    await expectText(sketch,prompt)
    assert.equal(calls.some(([p])=>p!=="/tinker/board"),false)
    await page.waitForSelector(send+":enabled")
    await page.click(send)
    await expectText(sketch,prompt)
    await status("Run unavailable")
    await back()
    await page.reload()
    await expectText(chat,draft)
    // A direct Chief build request should stop on failed verification.
    // Retrying a board read is not renewed consent to dispatch the build.
    mode="transient"
    await page.waitForSelector('[aria-label="Conversation mode"]')
    await page.$eval(chat,el=>{el.focus();el.select()})
    await page.keyboard.sendCharacter(prompt)
    await page.keyboard.press("Enter")
    await status("Canvas unavailable")
    await expectText(sketch,prompt)
    assert.equal(await page.$eval(send,b=>b.disabled),true)
    mode="ready"
    const retry=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Canvas unavailable")))
    await retry.asElement().click()
    await status("Synced")
    await page.waitForSelector(send+":enabled")
    await delay(250)
    await expectText(sketch,prompt)
    assert.deepEqual(calls.filter(([p])=>p!=="/tinker/board"),[["/tinker/runs","prepare"]])
    await toggle("Chat")
    mode="tracker"
    await toggle("Tinker")
    const enable=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Enable GitHub sync")))
    await enable.asElement().click()
    await status("Access changed")
    assert.equal(await page.$eval(send,b=>b.disabled),true)
    assert.ok(!await page.evaluate(()=>document.body.innerText.includes("Enable GitHub sync")))
    assert.deepEqual(calls.filter(([p])=>p==="/tinker/records").map(([,a])=>a),["read","enable"])
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({mode,calls,errors,page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

// Fixture agent output: no score data comes from the prompt or the model.
const game=leaderboard=>`<!doctype html><html><head><title>Friday regatta</title>
<meta name="dock-state" content="1">
<style>
body{margin:9% 12%;background:#fcf8ef;color:#193f3c;font:18px system-ui}
small{letter-spacing:.15em;font-weight:600} h1{font:48px Georgia}
input,button{padding:12px;font:inherit;color:inherit;border:1px solid #b2c8bc;border-radius:6px;max-width:60%}
button{background:#155849;color:white;cursor:pointer}li{padding:9px;border-bottom:1px solid #d6d8d0}
</style></head><body>
<small>FRIDAY / REGATTA</small><h1>Race to five</h1>
<p>Every buoy you round earns your crew a point.</p>
<input aria-label="Crew" placeholder="Crew name"> <button data-smoke>Round a buoy</button>
<p id="result"></p>${leaderboard?'<h2>Leaderboard</h2><ol></ol>':''}
<script>
const scores=window.dockState?.load()?.scores||{};
const crew=document.querySelector("input");
function render(name) {
  document.querySelector("#result").textContent=name?name+" · "+scores[name]:"No scores yet";
  const list=document.querySelector("ol");
  if(list)list.replaceChildren(...Object.keys(scores).sort((a,b)=>scores[b]-scores[a]).map(k=>{
    const row=document.createElement("li");row.textContent=k+" · "+scores[k];return row
  }));
}
document.querySelector("button").onclick=()=>{
  const name=crew.value.trim()||"Visitors";
  scores[name]=(scores[name]||0)+1;
  window.dockState?.save({scores});render(name)
};
render(Object.keys(scores).sort((a,b)=>scores[b]-scores[a])[0]);
</script></body></html>`

const crew="Gullwing",other="Windward"

async function draftReview(page,prompt){
  const frame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
  await frame.waitForSelector("#buildDraft:enabled",{visible:true})
  assert.equal(await frame.$eval("#draftBrief",el=>el.textContent.trim()),prompt)
  assert.match(await frame.$eval("#draftBudget",el=>el.textContent),/\$1(?:\.00)?\b/)
  return frame
}

async function buildLab(t,title,render,approve=()=>true,readRun=revision=>revision,share){
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(11000)
  await page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  const errors=[],runs=[],messages=[],checks=[],approvals=[]
  const submissions=new Map(),lookups=[]
  // Simulate a lost acknowledgement only *after* accepting a queued job.
  const network={dropAccepted:false,missingReceipt:false,failSave:false}
  const thread={...summary,title}
  let snapshot,revision=0
  async function handle(q){
    const url=new URL(q.url()),path=url.pathname
    if(q.method()!=="POST")return serveChief(q,messages,thread)
    assert.equal(url.origin,origin)
    const body=JSON.parse(q.postData())
    const json=(data,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(data)})
    assert.equal(body.scope,scope)
    if(path==="/tinker/records"){
      assert.equal(body.canvasId,id)
      assert.equal(body.action,"read")
      assert.ok(snapshot?.items.some(a=>a.id===body.toolId))
      return json({})
    }
    assert.equal(body.conversationId,id)
    if(path==="/tinker/board"){
      if(body.action==="read")return json({scope,revision,snapshot:body.revision===revision?undefined:snapshot})
      assert.equal(body.action,"save")
      assert.equal(body.revision,revision)
      assert.ok(validBoard(body.snapshot))
      if(network.failSave)return json({error:"Save failed"},500)
      snapshot=body.snapshot
      return json({scope,revision:++revision})
    }
    assert.ok(![crew,other].some(name=>q.postData().includes(name)),"Private team name left the board")
    if(path==="/tinker/share"&&share)return share(q,body,json,runs)
    if(path==="/tinker/preview-check"){
      checks.push([body.runId,body.passed])
      return json({})
    }
    if(path==="/tinker/turn"){
      for(const [role,text] of [["user",body.prompt],["assistant",body.reply]]){
        messages.push({...message,id:crypto.randomUUID(),role,text,meta:{kind:"tinker",
          experiment:role==="assistant"?body.experiment:undefined}})
      }
      return q.respond({status:204})
    }
    assert.equal(path,"/tinker/runs")
    if(body.action==="prepare"||body.action==="commit"){
      const source=trackerDocument(body.prompt)
      if(!source){assert.equal(body.action,"prepare");return json({available:false})}
      const html=checkedDocument(source)
      assert.ok(html)
      if(body.action==="prepare")return json({available:true,html})
      const saved={runId:crypto.randomUUID(),html,coder:"builder",parentRunId:null}
      runs.push({...saved,prompt:body.prompt,instant:true})
      return json({available:true,...saved})
    }
    if(body.action==="build"){
      const runId=crypto.randomUUID()
      const html=checkedDocument(render(!!body.input.parentRunId,body.input.prompt))
      assert.ok(html)
      runs.push({runId,...body.input,html})
      assert.match(body.approvalId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
      assert.ok(!submissions.has(body.approvalId),"Repeated build POST for one approval")
      const job={runId,agentKey:"builder",status:"queued"}
      submissions.set(body.approvalId,{input:body.input,job})
      if(network.dropAccepted)return q.abort("connectionreset")
      return json(job,202)
    }
    if(body.action==="receipt"){
      const accepted=submissions.get(body.approvalId)
      assert.ok(accepted,"Receipt must refer to the approved build")
      assert.deepEqual(body.input,accepted.input)
      lookups.push(accepted.job.runId)
      if(network.missingReceipt)return json({error:"Receipt unavailable"},409)
      return json(accepted.job)
    }
    if(body.action==="list"){
      const found=body.runId?runs.filter(r=>r.runId===body.runId):runs.slice(-25).reverse()
      return json({runs:found.map(r=>({id:r.runId,status:"succeeded",agent_key:"builder",
        created_at:summary.updatedAt,spent_cents:2,budget_cents:r.budgetCents}))})
    }
    assert.equal(body.action,"open")
    const {runId,parentRunId,html}=runs.find(r=>r.runId===body.runId)
    return json(await readRun({runId,parentRunId:parentRunId||null,html,coder:"builder"}))
  }
  page.on("pageerror",e=>errors.push(e.message))
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  page.on("dialog",async d=>{
    if(d.type()!=="confirm"||!d.message().includes("100 cents"))return d.dismiss()
    if(!approve())return d.dismiss()
    approvals.push(d.message())
    await d.accept()
  })
  const chat='textarea[placeholder^="Message"]'
  async function ask(text){
    await page.waitForSelector('[aria-label="Conversation mode"]')
    await page.focus(chat)
    await page.keyboard.sendCharacter(text)
    await page.keyboard.press("Enter")
  }
  async function saved(since){
    await page.waitForFunction((k,r)=>{
      const entry=JSON.parse(localStorage.getItem(k))
      return entry?.revision>r&&!entry.dirty&&document.body.innerText.includes("Synced")
    },{},cacheKey,since)
  }
  async function current(selector="#result"){
    const frame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
    const child=await (await frame.waitForSelector("article.current iframe")).contentFrame()
    await child.waitForSelector(selector)
    return child
  }
  async function reopen(){
    // Opening with no browser cache proves the scoped remote board is sufficient.
    await page.evaluate(k=>localStorage.removeItem(k),cacheKey)
    await page.goto(origin+"/assistant?id="+id)
    await page.waitForSelector(chat)
  }
  async function proof(name){
    if(process.env.TINKER_PROOF)await page.screenshot({path:process.env.TINKER_PROOF+"/tinker-"+name+".png"})
  }
  return {page,ask,saved,current,reopen,proof,errors,runs,messages,checks,approvals,network,lookups,
    get revision(){return revision},get snapshot(){return snapshot}}
}

test("Chief reopens and revises a scored game without leaking play data or replacing the original",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const lab=await buildLab(t,"Friday team game",game)
  const {page,ask,saved,current,reopen,proof,errors,runs,messages,checks,approvals}=lab
  async function score(frame,n,team=crew){
    await frame.$eval("input",field=>field.select())
    await frame.type("input",team)
    const prior=lab.revision
    for(let i=0;i<n;i++)await frame.click("button")
    await saved(prior)
  }
  const result=frame=>frame.$eval("#result",el=>el.textContent)
  try{
    await page.goto(origin+"/assistant?id="+id)
    const firstPrompt="Make me a little game for Friday’s team call."
    await ask(firstPrompt)
    await (await draftReview(page,firstPrompt)).click("#buildDraft")
    await saved(0)
    const original=await current()
    assert.equal(await result(original),"No scores yet")
    await score(original,1,other)
    await score(original,2)
    assert.equal(await result(original),crew+" · 2")
    await proof("regatta")
    const first=lab.snapshot.items[0]
    await reopen()
    const open=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Open artifact")))
    await open.asElement().click()
    assert.equal(await result(await current()),crew+" · 2")
    await reopen()
    const request="Add a leaderboard to that game."
    await ask(request)
    const send='button[aria-label="Send to Tinker"]:enabled'
    await page.waitForSelector(send)
    assert.equal(await page.$eval('textarea[aria-label="Tinker message"]',el=>el.value),request)
    assert.equal(approvals.length,0)
    const prior=lab.revision
    await page.click(send)
    await saved(prior)
    assert.equal(runs[1].parentRunId,runs[0].runId)
    const second=lab.snapshot.items[1]
    assert.equal(second.family,first.family)
    assert.equal(second.version,2)
    const revised=await current()
    assert.deepEqual(await revised.$$eval("li",rows=>rows.map(r=>r.textContent)),[crew+" · 2",other+" · 1"])
    await proof("leaderboard")
    await score(revised,1)
    assert.equal(await revised.$eval("li",el=>el.textContent),crew+" · 3")
    assert.deepEqual(lab.snapshot.items[0],first)

    // Similar titles must not silently select a different version or start a job.
    await reopen()
    const next="Add a countdown to that game."
    await ask(next)
    const pick='select[aria-label="Version to revise"]'
    await page.waitForSelector(pick)
    assert.equal(await page.$eval(pick,el=>el.value),"")
    assert.equal(await page.$(send),null)
    assert.equal(approvals.length,1)
    await page.select(pick,first.id)
    await page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},pick,first.id)
    await page.waitForSelector(send)
    assert.equal(await result(await current()),crew+" · 2")
    await page.select(pick,second.id)
    await page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},pick,second.id)
    await page.waitForSelector(send)
    assert.equal(await page.$eval('textarea[aria-label="Tinker message"]',el=>el.value),next)
    assert.equal(await (await current()).$eval("li",el=>el.textContent),crew+" · 3")
    await proof("reopened")
    const discard=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText==="Discard draft"))
    await discard.asElement().click()
    await page.waitForSelector(pick,{hidden:true})
    assert.equal(runs.length,2)
    assert.equal(approvals.length,1)
    const before=lab.revision
    await page.focus('textarea[aria-label="Tinker message"]')
    const fresh="Make a new game for a different team."
    await page.keyboard.sendCharacter(fresh)
    await page.waitForSelector(send)
    await page.click(send)
    await (await draftReview(page,fresh)).click("#buildDraft")
    await saved(before)
    assert.equal(runs[2].parentRunId,undefined)
    assert.equal(await result(await current()),"No scores yet")
    assert.equal(approvals.length,1)
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.equal(messages.length,6)
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({revision:lab.revision,runs:runs.length,errors,page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

test("Home offers a blank-slate Tinker build without guessing the idea or billing on typing",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:45000,
},async t=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(10000)
  await page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  const prompt="Make me a silly excuse spinner"
  const writes=[],errors=[]
  let approvals=0
  async function handle(q){
    const url=new URL(q.url()),path=url.pathname
    if(q.method()!=="POST" || url.origin!==origin)return serveChief(q,[])
    const body=JSON.parse(q.postData())
    writes.push([path,body.action])
    const json=(value,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(value)})
    if(path==="/api/conversations"){
      assert.equal(body.title,prompt)
      assert.equal(body.projectId,projectId)
      assert.deepEqual(body.expectedViewer,{userId:viewerId,workspaceId})
      return json({id,draftScope},201)
    }
    assert.equal(body.scope,scope)
    assert.equal(body.conversationId,id)
    if(path==="/tinker/board"){
      assert.equal(body.action,"read")
      return json({scope,revision:0})
    }
    assert.equal(path,"/tinker/runs")
    assert.equal(body.action,"prepare")
    assert.equal(body.prompt,prompt)
    return json({available:false})
  }
  page.on("pageerror",e=>errors.push(e.message))
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  page.on("dialog",async d=>{
    if(d.type()==="confirm" && d.message().includes("100 cents"))approvals++
    await d.dismiss()
  })
  await page.goto(origin+"/assistant")
  const home='textarea[placeholder^="Ask a question"]'
  await page.waitForSelector(home)
  await page.click('form button[title="Choose the project for this chat"]')
  const project=await page.waitForFunction(()=>[...document.querySelectorAll("form button")].find(b=>b.textContent==="Kestrel"))
  await project.asElement().click()
  await page.waitForSelector(home)
  await page.focus(home)
  await page.keyboard.sendCharacter(prompt)
  const button=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Build in Tinker")))
  assert.deepEqual(writes,[])
  await button.asElement().click()
  const frame=await draftReview(page,prompt)
  assert.equal(writes.some(([,action])=>action==="build"),false)
  await frame.click("#editDraft")
  await page.waitForFunction(value=>document.activeElement?.getAttribute("aria-label")==="Tinker message"&&document.activeElement.value===value,{},prompt)
  assert.equal(await page.$eval('textarea[aria-label="Tinker message"]',el=>el.value),prompt)
  assert.equal(approvals,0)
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[["/api/conversations",undefined],["/tinker/board","read"],["/tinker/runs","prepare"]])
})

// Synthetic Builder responses only. Neither the product example nor its artwork
// ships with Dock. The tracker below uses the production, no-model renderer.
const concept=landing=>`<!doctype html><html><head><title>Folding Lanterns · ${landing?"Landing page":"Concept"}</title>
<style>
body{margin:0;background:#f6f1e4;color:#19364d;font:16px/1.45 system-ui;padding:6vw}
header,footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid;padding-top:16px}
header{font-size:11px;letter-spacing:.16em;text-transform:uppercase}
h1{font:normal 8vw/1 Georgia;letter-spacing:-.05em;margin:6vw 0 0}p{max-width:32em}
button{border:0;background:#19364d;color:white;padding:12px 18px;border-radius:24px;font:inherit}
svg{display:block;margin:1vw auto 5vw;color:#194c64;width:95%}
</style></head><body><header>Portside &nbsp; / &nbsp; 01<span>Sample · ${landing?"Landing page":"Concept"}</span></header>
<h1>${landing?"Pack light. Stay late.":"Folding Lanterns"}</h1>
<p>${landing?"A folding lantern for nights at camp.":"A lantern that packs flat for the trail. Open the pleated shade to light the whole table."}</p>
<svg viewBox="0 0 560 235" role="img" aria-label="Foldable camp lantern">
<ellipse cx="280" cy="208" rx="122" ry="7" fill="#ded7c7"/>
<path d="M241 56a39 39 0 0 1 78 0" fill="none" stroke="currentColor" stroke-width="8"/>
<rect x="207" y="46" width="146" height="162" rx="18" fill="currentColor"/>
<path d="M207 72h146l8 14-8 14 8 14-8 14 8 14-8 14 8 14-8 10H207l-8-10 8-14-8-14 8-14-8-14 8-14-8-14Z" fill="#f9d99b" stroke="currentColor" stroke-width="3"/>
<path d="M208 100h144M208 128h144M208 156h144" stroke="#c48e3d" stroke-width="2"/>
</svg><footer><span id="result">01 &nbsp; Atlantic blue</span><button data-smoke>Try another color</button></footer>
<script>let coral=false;document.querySelector("button").onclick=()=>{
coral=!coral;document.querySelector("svg").style.color=coral?"#b64031":"#194c64";
document.querySelector("#result").textContent=coral?"02 · Coral":"01 · Atlantic blue"
}</script></body></html>`

test("Chief recovers a lost Tinker acknowledgement without a second build or invented receipt",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:45000,
},async t=>{
  const lab=await buildLab(t,"Folding Lanterns",concept)
  const {page,ask,saved,current,reopen,runs,checks,approvals,messages,errors,network,lookups}=lab
  network.dropAccepted=true
  try{
    await page.goto(origin+"/assistant?id="+id)
    const idea="Spin up an idea for folding lanterns."
    await ask(idea)
    const frame=await draftReview(page,idea)
    assert.equal(runs.length,0)
    await frame.click("#buildDraft")
    await saved(0)
    assert.equal(runs.length,1)
    assert.deepEqual(lookups,[runs[0].runId])
    const original=lab.snapshot.items[0]
    assert.equal(original.runId,runs[0].runId)
    const preview=await current()
    await preview.click("button")
    assert.match(await preview.$eval("#result",el=>el.innerText),/Coral/)

    // This time the revision was accepted but even its receipt is unavailable.
    // The visible draft is not permission to send another paid build.
    network.missingReceipt=true
    await reopen()
    const change="Turn that into a landing page."
    await ask(change)
    const send='button[aria-label="Send to Tinker"]:enabled'
    await page.waitForSelector(send)
    await page.click(send)
    await page.waitForFunction(()=>[...document.querySelectorAll('[role="alert"]')].some(el=>el.innerText.includes("Recent builds")))
    assert.equal(await page.$eval('textarea[aria-label="Tinker message"]',el=>el.value),change)
    assert.equal(approvals.length,1)
    assert.equal(runs.length,2)
    assert.equal(runs[1].parentRunId,runs[0].runId)
    assert.deepEqual(lookups,runs.map(r=>r.runId))
    assert.deepEqual(lab.snapshot.items,[original])
    assert.deepEqual(checks,[[runs[0].runId,true]])
    assert.deepEqual(messages.filter(m=>m.role==="assistant").map(m=>m.meta.experiment),[runs[0].runId])

    // Follow the warning through the real composer controls. The owner can open
    // the completed revision without approving another job or editing v1.
    await page.click('button[aria-label="Tinker controls"]')
    const recent=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText==="Recent builds"))
    await recent.asElement().click()
    const canvasFrame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
    const prior=lab.revision
    const revision=await canvasFrame.waitForFunction(prefix=>[...document.querySelectorAll("dialog[open] .chooser button")].find(b=>b.textContent.includes(prefix)),{},runs[1].runId.slice(0,8))
    await revision.asElement().click()
    await saved(prior)
    assert.equal(lab.snapshot.items[1].runId,runs[1].runId)
    assert.deepEqual(lab.snapshot.items[0],original)
    assert.equal(await (await current()).$eval("h1",el=>el.innerText),"Pack light. Stay late.")
    assert.equal(runs.length,2)
    assert.equal(approvals.length,1)
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({errors,lookups,runs:runs.length,page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

test("Chief takes a rough concept to a landing page and starts an independent instant GTM tracker",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const lab=await buildLab(t,"Folding Lanterns",concept)
  const {page,ask,saved,current,reopen,proof,runs,checks,approvals,messages,errors}=lab
  const idea="Spin up an idea for folding lanterns."
  const change="Turn that into a landing page."
  const tracker="Spin up an internal GTM tracker."
  try{
    await page.goto(origin+"/assistant?id="+id)
    await ask(idea)
    const frame=await draftReview(page,idea)
    await proof("brief")
    assert.equal(runs.length,0)
    await frame.click("#buildDraft")
    await saved(0)
    assert.equal(runs[0].prompt,idea)
    assert.equal(runs[0].budgetCents,100)
    const original=lab.snapshot.items[0]
    const preview=await current()
    await proof("concept-fixture")
    await preview.click("button")
    assert.match(await preview.$eval("#result",el=>el.innerText),/Coral/)

    await reopen()
    await ask(change)
    const send='button[aria-label="Send to Tinker"]:enabled'
    await page.waitForSelector(send)
    assert.equal(await page.$eval('textarea[aria-label="Tinker message"]',el=>el.value),change)
    assert.equal(runs.length,1)
    const beforeChange=lab.revision
    await page.click(send)
    await saved(beforeChange)
    assert.equal(runs[1].parentRunId,runs[0].runId)
    assert.equal(lab.snapshot.items[1].family,original.family)
    assert.deepEqual(lab.snapshot.items[0],original)
    assert.equal(await (await current()).$eval("h1",el=>el.innerText),"Pack light. Stay late.")
    await proof("landing-fixture")

    await reopen()
    const beforeTracker=lab.revision
    await ask(tracker)
    await saved(beforeTracker)
    assert.equal(runs.length,3)
    assert.equal(runs[2].instant,true)
    assert.equal(runs[2].parentRunId,null)
    assert.equal(runs[2].html,trackerDocument(tracker))
    assert.equal(approvals.length,1) // Only the explicit landing-page revision is a native confirm.
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.deepEqual(messages.filter(m=>m.role==="assistant").map(m=>m.meta.experiment),runs.map(r=>r.runId))
    const tool=await current("#add")
    await proof("gtm")
    const beforeEdit=lab.revision
    await tool.click("#add")
    await tool.type("#name","Marina pilot")
    await tool.type("#owner","Alex")
    await tool.type("#goal","12 field tests")
    await tool.click("#save")
    await saved(beforeEdit)
    const records=JSON.parse(lab.snapshot.items[2].trackerState)
    assert.ok(records.some(r=>r.name==="Marina pilot"&&r.owner==="Alex"&&r.goal==="12 field tests"))
    await reopen()
    const open=await page.waitForFunction(()=>{
      const cards=[...document.querySelectorAll("button")].filter(b=>b.textContent.includes("Open artifact"))
      return cards.length===3 && cards.at(-1)
    })
    await open.asElement().click()
    const restored=await current('[aria-label="Edit Marina pilot"]')
    assert.match(await restored.$eval("#list",el=>el.innerText),/12 field tests/)
    await proof("gtm-restored")
    assert.equal(runs.length,3)
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({errors,checks,runs:runs.map(r=>r.prompt),page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

test("Chat edits the reopened landing page, not the newer tracker or an older concept",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const landing="Build a landing page for folding lanterns."
  const edit="Change this headline to Pack light. Stay late."
  const originalHeadline="Carry the campfire."
  let confirmations=0
  const lab=await buildLab(t,"Portside", (revision,prompt)=>{
    if(revision)return concept(true)
    if(prompt===landing)return concept(true).replace("Pack light. Stay late.",originalHeadline)
    return concept(false)
  },()=>++confirmations===2)
  const {page,ask,current,reopen,proof,runs,saved,approvals,errors,checks,messages}=lab
  const send='button[aria-label="Send to Tinker"]:enabled'
  const pick='select[aria-label="Artifact and version"]'
  const sketch='textarea[aria-label="Tinker message"]'
  const headline=frame=>frame.$eval("h1",el=>el.innerText)
  try{
    await page.goto(origin+"/assistant?id="+id)
    for(const prompt of ["Spin up an idea for folding lanterns.",landing]){
      const before=lab.revision
      await ask(prompt)
      await (await draftReview(page,prompt)).click("#buildDraft")
      await saved(before)
      await reopen()
    }
    const beforeTracker=lab.revision
    await ask("Spin up an internal GTM tracker.")
    await saved(beforeTracker)
    const tracker=await current("#add")
    const beforeEdit=lab.revision
    await tracker.click("#add")
    await tracker.type("#name","Marina pilot")
    await tracker.click("#save")
    await saved(beforeEdit)
    const prior=lab.snapshot.items
    assert.match(prior[2].trackerState,/Marina pilot/)
    assert.equal(prior[1].version,1)

    // Deliberately choose the middle receipt after clearing the local canvas.
    await reopen()
    const open=await page.waitForFunction(()=>{
      const cards=[...document.querySelectorAll("button")].filter(b=>b.textContent.includes("Open artifact"))
      return cards.length===3 && cards[1]
    })
    await open.asElement().click()
    await page.waitForFunction((s,id)=>document.querySelector(s)?.value===id && document.body.innerText.includes("Synced"),{},pick,prior[1].id)
    assert.equal(await headline(await current()),originalHeadline)
    const chat=await page.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Conversation mode"] button')].find(b=>b.innerText.trim()==="Chat"))
    await chat.asElement().click()
    await page.waitForSelector('textarea[placeholder^="Message"]')
    await ask(edit)
    await page.waitForSelector(send)
    assert.equal(await page.$eval(sketch,el=>el.value),edit)
    assert.equal(await page.$eval(pick,el=>el.value),prior[1].id)
    assert.equal(await page.$('select[aria-label="Version to revise"]'),null)
    assert.equal(await headline(await current()),originalHeadline)
    assert.equal(confirmations,0)
    assert.equal(runs.length,3)
    await proof("receipt-staged")

    await page.click(send)
    await page.waitForFunction(()=>document.body.innerText.includes("No run submitted."))
    assert.equal(confirmations,1)
    assert.equal(runs.length,3)
    assert.equal(messages.length,6)
    assert.equal(await page.$eval(sketch,el=>el.value),edit)
    const beforeRevision=lab.revision
    await page.waitForSelector(send)
    await page.click(send)
    await saved(beforeRevision)
    assert.equal(approvals.length,1)
    assert.equal(confirmations,2)
    assert.equal(runs.length,4)
    assert.equal(runs[3].parentRunId,runs[1].runId)
    assert.equal(runs[3].prompt,edit)
    assert.equal(runs[3].budgetCents,100)
    assert.ok(!JSON.stringify(runs[3]).includes("Marina pilot"))
    const revised=await current()
    assert.equal(await headline(revised),"Pack light. Stay late.")
    await revised.click("button")
    assert.match(await revised.$eval("#result",el=>el.innerText),/Coral/)
    await proof("receipt-revised")
    assert.equal(lab.snapshot.items[3].version,2)
    assert.equal(lab.snapshot.items[3].family,prior[1].family)
    assert.deepEqual(lab.snapshot.items.slice(0,3),prior)
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({errors,checks,confirmations,runs:runs.map(r=>r.prompt),page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

// The visual advisory is not a reviewer verdict or approval. Exercise the real
// sandbox, then the same explicit revision path used for founder-written briefs.
async function checkVersionBar(page,proof,version){
  for(const [width,height] of [[851,620],[890,620],[1160,760],[1440,900]]){
    await page.setViewport({width,height})
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    const extent=await page.$eval('select[aria-label="Artifact and version"]',el=>{
      const bar=el.parentElement
      const row=el.getBoundingClientRect()
      const inRow=Array.from(bar.querySelectorAll('button')).every(b=>{
        const rect=b.getBoundingClientRect()
        return rect.top<row.bottom&&rect.bottom>row.top
      })
      return [bar.scrollWidth,bar.clientWidth,el.clientWidth,inRow]
    })
    if(width===890||width===851)await proof("toolbar-"+version+"-"+width)
    assert.ok(extent[0]<=extent[1]&&extent[2]>=96&&extent[3], "Version toolbar overflow at "+width+"px: "+extent)
  }
}

test("Chief offers an optional craft revision for visible placeholder copy",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const prompt="Build me a landing page for folding lanterns."
  const placeholder="[Your headline here]"
  const fix="Replace placeholder headline copy with specific, truthful product copy. Preserve the design direction, existing interactions, and saved data."
  let confirmations=0
  const lab=await buildLab(t,"Portside",revision=>revision?concept(true):concept(true).replace("Pack light. Stay late.",placeholder),()=>++confirmations===2)
  const {page,ask,current,proof,runs,saved,checks,messages,approvals,errors}=lab
  const send='button[aria-label="Send to Tinker"]:enabled',sketch='textarea[aria-label="Tinker message"]'
  const note="[data-tinker-design-note]"
  const headline=frame=>frame.$eval("h1",el=>el.innerText)
  const button=(frame,label)=>frame.waitForFunction(text=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()===text&&!b.disabled&&b.getClientRects().length),{},label)
  try{
    await page.goto(origin+"/assistant?id="+id)
    await ask(prompt)
    await (await draftReview(page,prompt)).click("#buildDraft")
    await saved(0)
    const original=structuredClone(lab.snapshot.items[0])
    const artifact=await current()
    assert.equal(await headline(artifact),placeholder)
    const frame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
    // Advisory and a genuinely usable original coexist.
    const advisory=await page.waitForSelector(note,{visible:true})
    assert.match(await advisory.evaluate(el=>el.innerText),/placeholder/i)
    await artifact.click("button")
    assert.match(await artifact.$eval("#result",el=>el.innerText),/Coral/)
    assert.deepEqual(checks,[[runs[0].runId,true]])
    assert.equal(runs.length,1)
    assert.equal(approvals.length,0)
    await proof("craft-advisory")
    await (await button(page,"Draft a fix")).asElement().click()
    await page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},sketch,fix)
    await page.waitForSelector(send)
    assert.equal(confirmations,0)
    assert.equal(runs.length,1)
    assert.equal(await headline(await current()),placeholder)
    assert.equal(await page.$eval('select[aria-label="Artifact and version"]',el=>el.value),original.id)
    // The brief is editable before sending, and the job is not staged or dispatched
    // by merely opening the advisory's action.
    await page.focus(sketch)
    await page.keyboard.down("Control")
    await page.keyboard.press("End")
    await page.keyboard.up("Control")
    await page.keyboard.sendCharacter(" Keep the product name.")
    const edited=fix+" Keep the product name."
    assert.equal(await page.$eval(sketch,el=>el.value),edited)
    await proof("craft-draft")
    await page.click(send)
    await page.waitForFunction(()=>document.body.innerText.includes("No run submitted."))
    assert.equal(confirmations,1)
    assert.equal(runs.length,1)
    assert.equal(messages.length,2)
    assert.equal(approvals.length,0)
    assert.deepEqual(lab.snapshot.items,[original])
    assert.equal(await page.$eval(sketch,el=>el.value),edited)
    const before=lab.revision
    await page.waitForSelector(send)
    await page.click(send)
    await saved(before)
    assert.equal(confirmations,2)
    assert.equal(approvals.length,1)
    assert.equal(runs.length,2)
    assert.equal(runs[1].parentRunId,runs[0].runId)
    assert.equal(runs[1].prompt,edited)
    assert.equal(runs[1].budgetCents,100)
    assert.deepEqual(lab.snapshot.items[0],original)
    assert.equal(lab.snapshot.items[1].version,2)
    assert.equal(lab.snapshot.items[1].family,original.family)
    const revised=await current()
    assert.equal(await headline(revised),"Pack light. Stay late.")
    await revised.click("button")
    assert.match(await revised.$eval("#result",el=>el.innerText),/Coral/)
    await page.waitForSelector(note,{hidden:true})
    await (await button(page,"Check")).asElement().click()
    await frame.waitForFunction(()=>document.querySelector('#hint').innerText==="No obvious heading or contrast issues spotted.")
    assert.equal(await page.$(note),null)
    assert.equal(runs.length,2)
    await checkVersionBar(page,proof,2)
    await proof("craft-resolved")
    await (await button(page,"Compare")).asElement().click()
    await frame.waitForSelector("#pairView",{visible:true})
    // Comparing versions still shows both independent revisions.
    const previews=await frame.$$("#pairView iframe")
    assert.equal(previews.length,2)
    assert.deepEqual(await Promise.all(previews.map(async el=>{
      const child=await el.contentFrame()
      await child.waitForSelector("h1")
      return headline(child)
    })),[placeholder,"Pack light. Stay late."])
    await proof("craft-compare")
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({errors,checks,confirmations,runs:runs.map(r=>r.prompt),page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

test("Chief rechecks an exact reopened design without sending work", {skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000},async t=>{
  const prompt="Build me a landing page for folding lanterns."
  const placeholder="[Your headline here]"
  const edit="Replace placeholder headline copy with specific, truthful product copy. Preserve the design direction, existing interactions, and saved data."
  let confirmations=0,reads=0,mismatchAt=0
  const lab=await buildLab(t,"Portside",revision=>revision?concept(true):concept(true).replace("Pack light. Stay late.",placeholder),()=>{confirmations++;return false},saved=>{reads++;return reads===mismatchAt?{...saved,html:saved.html+"<!-- changed -->"}:saved})
  const {page,ask,current,proof,runs,saved,checks,messages,approvals,errors,reopen}=lab
  const send='button[aria-label="Send to Tinker"]:enabled',sketch='textarea[aria-label="Tinker message"]'
  const note="[data-tinker-design-note]",pick='select[aria-label="Artifact and version"]'
  const headline=frame=>frame.$eval("h1",el=>el.innerText)
  async function recheck(){
    const action=await page.waitForFunction(()=>[...document.querySelectorAll('button')].find(b=>b.getAttribute("aria-label")==="Check preview"&&!b.disabled&&b.getClientRects().length))
    await action.asElement().click()
    return (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
  }
  async function hardOpen(n){
    await page.setCacheEnabled(false)
    await page.evaluate(()=>{localStorage.clear();sessionStorage.clear()})
    await page.reload({waitUntil:"domcontentloaded"})
    const open=await page.waitForFunction(n=>{
      const cards=[...document.querySelectorAll("button")].filter(b=>b.textContent.includes("Open artifact"))
      return cards.length===n && cards[0]
    },{},n)
    await open.asElement().click()
    await page.waitForFunction((s,id)=>document.querySelector(s)?.value===id && document.body.innerText.includes("Synced"),{},pick,lab.snapshot.items[0].id)
    const art=await current()
    assert.equal(await headline(art),placeholder)
    await art.click("button")
    assert.match(await art.$eval("#result",el=>el.innerText),/Coral/)
    assert.equal(await page.$(note),null)
    assert.equal(runs.length,n)
    assert.equal(messages.length,n*2)
    assert.equal(confirmations,0)
    assert.equal(approvals.length,0)
  }
  try{
    await page.goto(origin+"/assistant?id="+id)
    await ask(prompt)
    await (await draftReview(page,prompt)).click("#buildDraft")
    await saved(0)
    const original=structuredClone(lab.snapshot.items[0])
    const artifact=await current()
    assert.equal(await headline(artifact),placeholder)
    const advisory=await page.waitForSelector(note,{visible:true})
    assert.match(await advisory.evaluate(el=>el.innerText),/placeholder/i)
    await artifact.click("button")
    assert.match(await artifact.$eval("#result",el=>el.innerText),/Coral/)
    assert.deepEqual(checks,[[runs[0].runId,true]])
    assert.equal(reads,1)
    await hardOpen(1)
    assert.equal(reads,2) // Receipt open only, not a design check.
    mismatchAt=reads+1
    const rejected=await recheck()
    await rejected.waitForFunction(()=>document.querySelector('#hint').innerText==="Could not check this saved version. The original is unchanged.")
    assert.equal(await page.$(note),null)
    assert.equal(runs.length,1)
    assert.equal(reads,mismatchAt)
    await recheck()
    await page.waitForSelector(note,{visible:true})
    assert.match(await page.$eval(note,el=>el.innerText),/placeholder.*\sDraft a fix/i)
    assert.deepEqual(lab.snapshot.items,[original])
    assert.equal(await page.$('button[aria-label="Check preview"]'),null)
    await page.click('button[aria-label="Dismiss design note"]')
    mismatchAt=reads+2 // Saved source changed while the disposable preview was running.
    await recheck()
    await page.waitForFunction(()=>document.body.innerText.includes("Checking…"))
    await page.waitForSelector('button[aria-label="Check preview"]:enabled',{visible:true})
    assert.equal(reads,mismatchAt)
    assert.equal(await page.$(note),null)
    await recheck()
    await page.waitForSelector(note,{visible:true})
    assert.equal(reads,mismatchAt+2)
    await reopen()
    const beforeTracker=lab.revision
    await ask("Spin up an internal GTM tracker.")
    await saved(beforeTracker)
    const tracker=await current("#add")
    const beforeEdit=lab.revision
    await tracker.click("#add")
    await tracker.type("#name","Marina pilot")
    await tracker.click("#save")
    await saved(beforeEdit)
    const prior=structuredClone(lab.snapshot.items)
    assert.match(prior[1].trackerState,/Marina pilot/)
    assert.equal(prior[0].version,1)
    assert.deepEqual(prior[0],original)
    assert.ok(runs[1].instant)
    assert.equal(await page.$('button[aria-label="Check preview"]'),null)
    const beforeOpen=reads
    await hardOpen(2)
    assert.equal(reads,beforeOpen+1)
    await checkVersionBar(page,proof,1)
    await proof("reopened-review")
    await recheck()
    await page.waitForSelector(note,{visible:true})
    assert.match(await page.$eval(note,el=>el.innerText),/placeholder.*\sDraft a fix/i)
    assert.equal(await page.$eval(pick,el=>el.value),prior[0].id)
    await proof("reopened-craft")
    const fix=await page.waitForFunction(()=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==="Draft a fix"&&!b.disabled&&b.getClientRects().length))
    await fix.asElement().click()
    await page.waitForSelector(send)
    assert.equal(await page.$eval(sketch,el=>el.value),edit)
    assert.equal(await page.$eval(pick,el=>el.value),prior[0].id)
    assert.equal(await page.$('select[aria-label="Version to revise"]'),null)
    assert.equal(await headline(await current()),placeholder)
    assert.equal(confirmations,0)
    assert.equal(runs.length,2)
    await page.click(send)
    await page.waitForFunction(()=>document.body.innerText.includes("No run submitted."))
    assert.equal(confirmations,1)
    assert.equal(runs.length,2)
    assert.equal(approvals.length,0)
    assert.equal(messages.length,4)
    assert.equal(await page.$eval(sketch,el=>el.value),edit)
    assert.deepEqual(lab.snapshot.items,prior)
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.deepEqual(errors,[])
  }catch(error){console.log(JSON.stringify({errors,checks,confirmations,runs:runs.map(r=>r.prompt),page:await page.evaluate(()=>document.body.innerText.slice(-900))}));throw error}
})

test("Chief shares just the reviewed HTML version, rotates explicitly and revokes after reopening",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000
},async t=>{
  const prompt="Build me a landing page for folding lanterns."
  const calls=[]
  let link,unavailable=false,requireGesture=true
  const started=[],deferredErrors=[]
  const gesture=Promise.withResolvers()
  const lab=await buildLab(t,"Folding Lanterns",()=>concept(true),undefined,undefined,async (q,body,json,runs)=>{
    const {action}=body
    const {runId,html}=runs[0]
    const hash=createHash("sha256").update(html).digest("hex")
    assert.equal(q.headers()["x-tinker"],"1")
    assert.deepEqual(body,{action,scope,conversationId:id,runId,hash,...(action==="create"?{confirm:true}:{}),
      ...((action==="create"||action==="revoke")&&link?{shareId:link.shareId}:{})})
    calls.push(action)
    if(unavailable)return json({},409)
    if(action==="create"){
      if(requireGesture){
        // A WebKit clipboard write must already be waiting on the token
        // when the request settles, not started after the network response.
        assert.equal(await Promise.race([gesture.promise.then(()=>true),delay(2500,false)]),true)
        requireGesture=false
      }
      await delay(100)
      link={active:true,shareId:crypto.randomUUID(),expiresAt:new Date(Date.now()+604800000).toISOString()}
      return json({...link,token:String(calls.length).repeat(64)})
    }
    if(action==="revoke")link=undefined
    return json(link||{active:false})
  })
  const {page,runs,saved,current,ask,proof,errors}=lab
  const share='button[aria-label="Share"]',review='dialog[aria-label="Share version"]',input=review+' input'
  const create="Create & copy link"
  const copied=[],shared=[]
  let denyCopy=false
  const notice=text=>page.waitForFunction((selector,text)=>document.querySelector(selector)?.innerText.includes(text),{},review,text)
  const selected=()=>page.waitForFunction(s=>document.activeElement.matches(s)&&document.activeElement.selectionStart===0&&document.activeElement.selectionEnd===document.activeElement.value.length,{},input)
  const hasNative=()=>page.$$eval(review+" button",buttons=>buttons.some(b=>b.innerText.trim()==="Share…"))
  const action=text=>page.waitForFunction((s,text)=>[...document.querySelectorAll(s+" button")].find(b=>b.innerText.trim()===text&&!b.disabled&&b.getClientRects().length),{},review,text)
  async function click(text){await (await action(text)).asElement().click()}
  async function open(){await (await page.waitForSelector(share,{visible:true})).click();await page.waitForSelector(review+"[open]")}
  async function close(){
    await page.keyboard.press("Escape")
    await page.waitForSelector(review,{hidden:true})
    assert.equal(await page.evaluate(s=>document.activeElement.matches(s),share),true)
  }
  try{
    await page.goto(origin+"/assistant?id="+id)
    await ask(prompt)
    await (await draftReview(page,prompt)).click("#buildDraft")
    await saved(0)
    await current()
    assert.deepEqual(calls,[])
    // Exercise the real dialog but keep the clipboard and OS share sheet synthetic.
    await page.exposeFunction("copyAttempt",value=>{copied.push(value);return !denyCopy})
    await page.exposeFunction("nativeAttempt",value=>shared.push(value))
    await page.exposeFunction("gestureAttempt",types=>{started.push(types);gesture.resolve()})
    await page.exposeFunction("gestureRejected",()=>deferredErrors.push(true))
    await page.evaluate(()=>{
      const deferredClipboardWrite=async items=>{
        if(items.length!==1)throw Error("Expected exactly one clipboard item")
        await window.gestureAttempt(items[0].types)
        try{
          const value=await (await items[0].getType("text/plain")).text()
          if(!await window.copyAttempt(value))throw new DOMException("Blocked","NotAllowedError")
        }catch(error){
          await window.gestureRejected()
          throw error
        }
      }
      window.testDeferredClipboardWrite=deferredClipboardWrite
      Object.defineProperties(navigator,{
        clipboard:{value:{write:deferredClipboardWrite,async writeText(value){
          if(!await window.copyAttempt(value))throw new DOMException("Blocked","NotAllowedError")
        }}},
        share:{configurable:true,value:async data=>{
          const attempt=await window.nativeAttempt(data)
          window.nativeDone=true
          throw new DOMException("Not sent",attempt===1?"AbortError":"NotAllowedError")
        }},
      })
    })
    await open()
    await action(create)
    assert.match(await page.$eval(review,el=>el.innerText),/7[ -]days?\b/i)
    assert.equal(await hasNative(),false)
    assert.equal(await page.$eval(review+" pre",el=>el.textContent),runs[0].html)
    await proof("share-review")
    await page.setViewport({width:851,height:620})
    await proof("share-compact")
    await page.setViewport({width:1440,height:900})
    await close()
    assert.deepEqual(calls,["status"])
    unavailable=true
    await open()
    await action("Check status")
    assert.equal(await page.$(input),null)
    unavailable=false
    await click("Check status")
    assert.deepEqual(copied,[])
    await (await action(create)).asElement().click({clickCount:2})
    await page.waitForSelector(input)
    const url=await page.$eval(input,el=>el.value)
    assert.equal(url,origin+"/s/tinker#"+"4".repeat(64))
    await notice("Link copied.")
    assert.deepEqual(started,[["text/plain"]])
    assert.deepEqual(deferredErrors,[])
    assert.deepEqual(copied,[url])
    assert.deepEqual(shared,[])
    await click("Share…")
    await page.waitForFunction(()=>window.nativeDone===true)
    await action("Share…")
    assert.deepEqual(shared,[{url}])
    assert.doesNotMatch(await page.$eval(review,el=>el.innerText),/couldn’t open sharing|sent|cancelled|shared successfully/i)
    await click("Share…")
    await notice("Couldn’t open sharing")
    assert.deepEqual(shared,[{url},{url}])
    assert.equal(await page.$eval(input,el=>el.value),url)
    denyCopy=true
    await click("Copy link")
    await notice("Select Copy")
    await selected()
    assert.deepEqual(copied,[url,url])
    await close()
    assert.ok(await page.evaluate(secret=>![location.href,document.body.innerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage),JSON.stringify(history.state)].some(value=>value.includes(secret)),url.split("#")[1]))
    await open()
    await action("Replace link")
    await proof("share-active")
    assert.equal(await page.$(input),null)
    assert.equal(await hasNative(),false)
    await click("Replace link")
    await click("Cancel")
    assert.equal(calls.length,5)
    await page.evaluate(()=>{
      Object.defineProperty(navigator,"share",{value:undefined})
      delete navigator.clipboard.write
    })
    await click("Replace link")
    await click("Replace link")
    await page.waitForSelector(input)
    const replacement=await page.$eval(input,el=>el.value)
    assert.notEqual(replacement,url)
    await notice("Link ready.")
    await selected()
    assert.deepEqual(copied,[url,url,replacement])
    assert.doesNotMatch(await page.$eval(review,el=>el.innerText),/Link copied/)
    assert.equal(await hasNative(),false)
    denyCopy=false
    await click("Copy link")
    await notice("Link copied.")
    assert.deepEqual(copied,[url,url,replacement,replacement])
    await close()
    await open()
    await click("Stop sharing")
    await click("Stop sharing")
    await action(create)
    assert.equal(await page.$(input),null)
    assert.deepEqual(calls,["status","status","status","create","status","create","status","revoke"])
    // A rejected creation must not publish a URL (or blank text) to the OS,
    // even though the deferred clipboard operation began in the gesture.
    await page.evaluate(()=>{navigator.clipboard.write=window.testDeferredClipboardWrite})
    unavailable=true
    await click(create)
    await action("Check status")
    await page.waitForFunction(()=>!document.querySelector('dialog[aria-label="Share version"] input'))
    await delay(200)
    assert.deepEqual(started,[["text/plain"],["text/plain"]])
    assert.deepEqual(deferredErrors,[true])
    assert.deepEqual(copied,[url,url,replacement,replacement])
    assert.deepEqual(calls,["status","status","status","create","status","create","status","revoke","create"])
    assert.equal(link,undefined)
    assert.doesNotMatch(await page.$eval(review,el=>el.innerText),/Link copied\.|Link ready\./)
    assert.equal(runs.length,1)
    assert.deepEqual(errors,[])
  }catch(e){throw new Error([e.message,...errors].join("\n"))}
})

// Simulated Builder source, real Chief UI. These expected numbers are the
// independent oracle; the generated example alone does not prove the math.
const dinnerPrompt="Make a little break-even calculator for a founder dinner. 24 paid places, $35 each, $540 in costs."
test("Founder dinner: check an example, change the price and keep the numbers across a sponsored revision",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const lab=await buildLab(t,"Founder dinner",revision=>dinner(revision))
  const {page,ask,saved,current,proof,runs,approvals,checks,errors}=lab
  const values=frame=>frame.$$eval("input",els=>els.map(el=>Number(el.value)))
  const totals=frame=>frame.$$eval("#revenue,#balance,#seats",els=>Object.fromEntries(els.map(el=>[el.id,el.innerText])))
  const check='button[aria-label="Check preview"]:enabled'
  const passedCopy="I tried one sample input in a preview copy and got the expected result."
  async function checkAction(){
    const action=await page.waitForSelector(check,{visible:true})
    assert.equal(await action.evaluate(button=>button.innerText),"Check")
    assert.equal(await page.$('[data-interaction="passed"]'),null)
    assert.doesNotMatch(await page.$eval("body",el=>el.innerText),/Example matched/)
    return action
  }
  const originalTotals={revenue:"$672",balance:"$132",seats:"20"}
  async function edit(frame,selector,value){
    const prior=lab.revision
    await frame.$eval(selector,el=>{el.focus();el.select()})
    await page.keyboard.sendCharacter(value)
    await saved(prior)
  }
  try{
    await page.goto(origin+"/assistant?id="+id)
    await ask(dinnerPrompt)
    await (await draftReview(page,dinnerPrompt)).click("#buildDraft")
    await saved(0)
    const first=await current("#price")
    // The sample in the disposable preview must not change the live tool.
    assert.deepEqual(await values(first),[24,35,540])
    assert.deepEqual(await totals(first),{revenue:"$840",balance:"$300",seats:"16"})
    assert.equal(lab.snapshot.items[0].appState,undefined)
    await checkAction()
    await page.waitForFunction(text=>document.body.innerText.includes(text),{},passedCopy)
    await edit(first,"#price","28")
    assert.deepEqual(await totals(first),originalTotals)
    await first.click("h1")
    await proof("dinner")
    await (await checkAction()).click()
    const canvasFrame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
    await canvasFrame.waitForFunction(()=>document.querySelector('#hint').innerText==="One sample input matched the expected result.")
    await checkAction()
    assert.deepEqual(await totals(first),originalTotals)
    await edit(first,"#price","0")
    assert.equal((await totals(first)).seats,"Not possible")
    assert.doesNotMatch(await first.$eval("body",el=>el.innerText),/NaN|Infinity/)
    await edit(first,"#price","28")
    const original=lab.snapshot.items[0]
    const prior=lab.revision
    const prompt="Now add a sponsor contribution and keep my numbers."
    await page.focus('textarea[aria-label="Tinker message"]')
    await page.keyboard.sendCharacter(prompt)
    await page.click('button[aria-label="Send to Tinker"]:enabled')
    await saved(prior)
    const revised=await current("#sponsor")
    assert.equal(runs[1].parentRunId,runs[0].runId)
    assert.equal(runs[1].prompt,prompt)
    assert.deepEqual(await values(revised),[24,28,540,0])
    assert.deepEqual(await totals(revised),originalTotals)
    await edit(revised,"#sponsor","100")
    assert.deepEqual(await totals(revised),{revenue:"$672",balance:"$232",seats:"16"})
    assert.deepEqual(lab.snapshot.items[0],original)
    await checkAction()
    await page.waitForFunction(text=>document.body.innerText.includes(text),{},passedCopy)
    await revised.click("h1")
    await proof("dinner-sponsored")
    await page.select('select[aria-label="Artifact and version"]',original.id)
    await canvasFrame.waitForSelector('article.current[id="'+original.id+'"]')
    await page.waitForFunction(id=>document.querySelector('select[aria-label="Artifact and version"]')?.value===id,{},original.id)
    await checkAction()
    const restored=await current("#price")
    assert.deepEqual(await values(restored),[24,28,540])
    assert.deepEqual(await totals(restored),originalTotals)
    assert.equal(runs.length,2)
    assert.equal(approvals.length,1)
    assert.deepEqual(checks,runs.map(r=>[r.runId,true]))
    assert.deepEqual(errors,[])
  }catch(error){
    t.diagnostic(JSON.stringify({errors,checks,page:await page.evaluate(()=>document.body.innerText.slice(-900))}))
    throw error
  }
})

test("Founder dinner: a running tool with wrong math offers an editable fix, not another paid build",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:45000,
},async t=>{
  const lab=await buildLab(t,"Founder dinner",()=>dinner(false,true))
  const {page,ask,saved,current,proof,runs,approvals,checks,errors}=lab
  await page.goto(origin+"/assistant?id="+id)
  await ask(dinnerPrompt)
  await (await draftReview(page,dinnerPrompt)).click("#buildDraft")
  await saved(0)
  const tool=await current("#balance")
  assert.equal(await tool.$eval("#balance",el=>el.innerText),"$300")
  await page.waitForSelector('[data-tinker-design-note][data-interaction="failed"]',{visible:true})
  assert.equal(await page.$('[data-interaction="passed"]'),null)
  assert.doesNotMatch(await page.$eval("body",el=>el.innerText),/Example matched/)
  assert.deepEqual(checks,[[runs[0].runId,false]])
  await proof("dinner-draft")
  const fix=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Draft a fix"))
  await fix.asElement().click()
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Tinker message"]')?.value.includes("Fix the sample interaction"))
  await page.waitForSelector('button[aria-label="Send to Tinker"]:enabled')
  assert.equal(await page.$eval('select[aria-label="Artifact and version"]',el=>el.value),lab.snapshot.items[0].id)
  assert.equal(runs.length,1)
  assert.equal(approvals.length,0)
  assert.deepEqual(errors,[])
})

for(const failedSave of [false,true])test("Recent builds recovers tested evidence from a lost acknowledgement"+(failedSave?" only when the save succeeds":""),{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:55000,
},async t=>{
  const lab=await buildLab(t,"Founder dinner",()=>dinner(false,true))
  const {page,ask,saved,current,reopen,runs,checks,approvals,messages,errors,network}=lab
  network.dropAccepted=true
  network.missingReceipt=true
  await page.goto(origin+"/assistant?id="+id)
  await ask(dinnerPrompt)
  await (await draftReview(page,dinnerPrompt)).click("#buildDraft")
  await page.waitForFunction(()=>[...document.querySelectorAll('[role="alert"]')].some(el=>el.innerText.includes("Recent builds")))
  assert.equal(runs.length,1)
  assert.equal(checks.length,0)
  assert.equal(messages.filter(m=>m.role==="assistant").length,0)
  await reopen()
  await (await page.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Conversation mode"] button')].find(b=>b.innerText==="Tinker"))).asElement().click()
  await page.waitForFunction(()=>document.body.innerText.includes("Synced"))
  await page.click('button[aria-label="Tinker controls"]')
  await (await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText==="Recent builds"))).asElement().click()
  const canvasFrame=await (await page.waitForSelector('iframe[title="Tinker artifact"]')).contentFrame()
  const revision=await canvasFrame.waitForFunction(prefix=>[...document.querySelectorAll("dialog[open] .chooser button")].find(b=>b.textContent.includes(prefix)),{},runs[0].runId.slice(0,8))
  network.failSave=failedSave
  await revision.asElement().click()
  await current("#balance")
  if(failedSave){
    const retry=await page.waitForFunction(()=>[...document.querySelectorAll("button[data-warning=true]")].find(b=>b.innerText.includes("Retry")))
    assert.equal(await page.$('[data-tinker-design-note]'),null)
    network.failSave=false
    await retry.asElement().click()
    await saved(0)
    assert.equal(await page.$('[data-tinker-design-note]'),null)
  }else{
    await saved(0)
    await page.waitForSelector('[data-tinker-design-note][data-interaction="failed"]',{visible:true})
  }
  assert.equal(await page.$('[data-interaction="passed"]'),null)
  assert.doesNotMatch(await page.$eval("body",el=>el.innerText),/Example matched/)
  assert.deepEqual(checks,[[runs[0].runId,false]])
  assert.equal(runs.length,1)
  assert.equal(approvals.length,0)
  assert.deepEqual(errors,[])
})
