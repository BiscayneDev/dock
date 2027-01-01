import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {readFileSync} from "node:fs"
import {setTimeout as delay} from "node:timers/promises"
import puppeteer from "puppeteer-core"

const origin="http://127.0.0.1:3457"
const id="61fc3243-e3da-81f6-aefe-bc7558d30c82"
const projectId=null
const workspaceId="01ff86cb-0e89-47cf-8979-5d53144331ea"
const viewerId="828edd56-e931-4265-8997-fe2b44334faf"
const scope=createHash("sha256").update(JSON.stringify(["tinker:v1",workspaceId,viewerId,id,projectId])).digest("hex")
const draftScope={mode:"hosted",workspaceId,userId:viewerId,projectId,conversationId:id,agent:"vic"}
const summary={id,agent:"vic",projectId,projectName:null,editable:true,title:"Dinghy draft",updatedAt:"2026-03-01T12:00:00Z",latestPreview:""}
const prompt="Spin up an idea for folding lanterns"
const canvas=readFileSync("app/tinker/canvas.html","utf8")
  .replace("/*BOARD*/",()=>readFileSync("app/tinker/sync.mjs","utf8").replace("export function syncCanvas","function syncCanvas"))
  .replace("/*SCOPE*/null",JSON.stringify(scope))
  .replace("const queuedBuilds=0","const queuedBuilds=100")
const entry=origin+"/assistant?id="+id+"&draft=dinghy"

test("Dinghy link resumes a private staged idea without starting work; Send still asks for approval",{
  skip:!process.env.DOCK_CHIEF_BROWSER,timeout:65000,
},async t=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  page.setDefaultTimeout(8500)
  let snapshot={items:[],lines:[],dinghyDraft:{prompt}},revision=1,messages=[]
  const actions=[],errors=[]
  page.on("pageerror",error=>errors.push(error.message))
  page.on("request",async q=>{
    try{
      const url=new URL(q.url()),path=url.pathname
      if(url.origin!==origin)return q.abort()
      const json=(body,status=200)=>q.respond({status,contentType:"application/json",body:JSON.stringify(body)})
      if(q.method()==="HEAD")return q.respond({status:204})
      if(q.method()==="GET"){
        if(path==="/api/workspace")return json({viewerId,workspaceId,projects:[],
          chief:{id:"chief",runtimeAgent:"vic",displayName:"Chief",role:"Chief of Staff"}})
        if(path==="/api/conversations")return json([summary])
        if(path==="/api/conversations/"+id)return json({...summary,messages,draftScope})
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
      const body=JSON.parse(q.postData())
      assert.equal(body.scope,scope)
      assert.equal(body.conversationId,id)
      if(path==="/tinker/board"){
        assert.equal(body.action,"read")
        return json({scope,revision,snapshot:body.revision===revision?undefined:snapshot})
      }
      actions.push(body.action)
      assert.equal(path,"/tinker/runs")
      assert.equal(body.action,"prepare")
      assert.equal(body.prompt,prompt)
      return json({available:false})
    }catch(error){errors.push(String(error));return q.abort()}
  })
  const composer='textarea[aria-label="Tinker message"]'
  const frameSelector='iframe[title="Tinker artifact"]'
  const expectText=value=>page.waitForFunction((selector,text)=>document.querySelector(selector)?.value===text,{},composer,value)
  const synced=()=>page.waitForFunction(()=>document.body.innerText.includes("Synced"))
  try{
    await page.goto(entry,{waitUntil:"domcontentloaded"})
    await synced()
    await expectText(prompt)
    assert.ok(await page.evaluate(()=>document.body.innerText.includes("Draft from Dinghy. Sending starts work in this Dock workspace")))
    assert.equal(await page.evaluate(value=>Object.values(localStorage).some(raw=>raw.includes(value)),prompt),false)
    await delay(250)
    assert.deepEqual(actions,[])
    await page.click('button[aria-label="Send to Tinker"]:enabled')
    const frame=await (await page.waitForSelector(frameSelector)).contentFrame()
    await frame.waitForSelector("#draftReview[open]")
    assert.deepEqual(actions,["prepare"])
    await frame.click("#editDraft")
    await expectText(prompt)
    // The same authenticated empty board without the explicit link does not
    // populate the composer. The draft still exists for explicit resumption.
    await page.goto(origin+"/assistant?id="+id,{waitUntil:"domcontentloaded"})
    const recovery=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Open draft from Dinghy"))
    assert.ok(recovery.asElement())
    const toggle=await page.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Conversation mode"] button')].find(b=>b.innerText.trim()==="Tinker"))
    await toggle.asElement().click()
    await synced()
    await expectText("")
    const chatTab=await page.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Conversation mode"] button')].find(b=>b.innerText.trim()==="Chat"))
    await chatTab.asElement().click()
    const recover=await page.waitForFunction(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Open draft from Dinghy"))
    await recover.asElement().click()
    await synced()
    await expectText(prompt)
    assert.ok(page.url().includes("draft=dinghy"))
    // A completed board opens the original result, not its staging brief.
    revision=2
    snapshot={items:[{kind:"note",name:"Saved work",text:"Existing artifact",id:"11111111-1111-4111-8111-111111111111",left:1,top:1,angle:0,w:240,version:1}],lines:[],dinghyDraft:{prompt}}
    messages=[{id:"c176be64-c9cc-429e-afcf-a3ef6f86f839",agent:"vic",role:"assistant",text:"Existing artifact saved.",createdAt:summary.updatedAt}]
    await page.goto(entry,{waitUntil:"domcontentloaded"})
    await synced()
    await expectText("")
    await page.waitForSelector(frameSelector)
    await page.waitForFunction(()=>document.querySelector('select[aria-label="Artifact and version"]')?.selectedOptions[0]?.textContent==="v1 · Saved work")
    assert.deepEqual(actions,["prepare"])
    assert.deepEqual(errors,[])
  }catch(error){t.diagnostic(JSON.stringify({actions,errors,page:await page.evaluate(()=>document.body.innerText.slice(-600))}));throw error}
})
