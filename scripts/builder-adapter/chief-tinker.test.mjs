// Use the partial Next /assistant lab on loopback. No auth, database or model services.
import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {readFileSync} from "node:fs"
import {setTimeout as delay} from "node:timers/promises"
import puppeteer from "puppeteer-core"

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
    if(url.origin!==origin)return q.abort()
    const json=(body,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(body)})
    if(q.method()==="HEAD")return q.respond({status:204})
    if(q.method()==="GET"){
      if(path==="/api/workspace")return json({viewerId,workspaceId,projects:[{id:projectId,name:"Kestrel"}],
        chief:{id:"chief",runtimeAgent:"vic",displayName:"Chief",role:"Chief of Staff"}})
      if(path==="/api/conversations")return json([summary])
      if(path==="/api/conversations/"+id)return json({...summary,messages:[message],draftScope})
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
