// Same isolated Next /assistant lab as chief-browser.test.mjs. Loopback only.
import {test} from "node:test"
import assert from "node:assert/strict"
import puppeteer from "puppeteer-core"
import {owner, workspace, other, projects} from "./chief-fixture.mjs"
import {startChief} from "./chief-stream-fixture.mjs"

test("Home preserves an unsent message across reload and a lost create acknowledgement", {skip:!process.env.DOCK_CHIEF_BROWSER,timeout:90000},async t=>{
  const {db,ctx,fixture,POST,detailForUser}=await startChief(t)
  const {POST:create}=await import("../../app/api/conversations/route.ts")
  const origin="http://127.0.0.1:3457"
  const bad=await create(new Request(origin+"/api/conversations",{method:"POST",body:JSON.stringify({expectedViewer:{userId:owner,workspaceId:other}})}))
  assert.equal(bad.status,409)
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  await page.setViewport({width:1440,height:900})
  await page.setRequestInterception(true)
  const errors=[],writes=[]
  const identity=Promise.withResolvers(), requested=Promise.withResolvers()
  const submitted=Promise.withResolvers(), deliver=Promise.withResolvers()
  let late, hold
  let lose=true, calls=0
  const text="Write a private reply to Fir. Do not send it."
  fixture.infer=async ({message,tools})=>{
    assert.equal(message,text)
    assert.equal(tools.stage_swarm_brief,undefined)
    calls++
    return {textStream:["Unsent memo for Fir"],steps:[]}
  }
  async function handle(q){
    const url=new URL(q.url()),path=url.pathname,method=q.method()
    if(url.origin!==origin)return q.abort()
    if(!/^\/(api|tinker)\//.test(path))return q.continue()
    const req=new Request(url,{method,headers:{origin,"content-type":"application/json"},body:q.postData()})
    const json=value=>q.respond({status:200,contentType:"application/json",body:JSON.stringify(value)})
    const respond=async r=>q.respond({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()})
    if(method!=="GET"){
      writes.push(path)
      if(path==="/api/conversations"){
        const result=await create(req)
        assert.equal(result.status,201)
        if(late){
          late.started.resolve()
          await late.release.promise
          return respond(result)
        }
        if(lose){lose=false;return q.abort("failed")}
        submitted.resolve()
        await deliver.promise
        return respond(result)
      }
      if(path==="/api/chat/stream"){
        const payload=JSON.parse(q.postData())
        assert.equal(payload.expectedChiefScope.userId,owner)
        assert.equal(payload.expectedChiefScope.workspaceId,workspace)
        return respond(await POST(req))
      }
      throw Error("Unexpected mutation "+path)
    }
    if(path==="/api/agents")return json([{id:"research",name:"Research",role:"Research desk"}])
    if(path.startsWith("/api/conversations/")){
      const detail=await detailForUser(ctx,path.split("/").at(-1))
      if(hold?.kind==="detail")await hold.release.promise
      await json(detail)
      hold?.detail.resolve()
      return
    }
    if(path==="/api/workspace"){
      requested.resolve()
      await identity.promise
      if(hold?.kind==="identity")await hold.release.promise
      await json({viewerId:owner,workspaceId:workspace,projects:[{id:projects[0],name:"Launch"}],chief:{id:"chief",runtimeAgent:"vic",displayName:"Chief",role:"Chief of Staff"}})
      hold?.identity.resolve()
      return
    }
    if(path==="/api/setup/status")return json({userName:"Alex"})
    if(path==="/api/approvals")return json({cards:[]})
    if(path==="/api/swarm/weekly")return json({projects:[]})
    if(path==="/tinker/overview")return json({crew:[]})
    return json([])
  }
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  page.on("pageerror",e=>errors.push(e.message))
  t.after(()=>{if(errors.length)console.error(errors,writes)})
  page.setDefaultTimeout(15000)
  const home='textarea[placeholder^="Ask a question"]'
  const restored=()=>page.waitForFunction((s,t)=>document.querySelector(s)?.value===t,{},home,text)
  await page.goto(origin+"/assistant")
  await requested.promise
  assert.equal(await page.$(home),null,"Home accepted input before identity")
  assert.deepEqual(writes,[])
  identity.resolve()
  await page.waitForSelector(home)
  await page.focus(home)
  await page.keyboard.sendCharacter(text)
  await page.waitForFunction(()=>document.body.innerText.includes("On this device"))
  await page.reload()
  await restored()
  assert.deepEqual(writes,[])
  // Attempt Enter in the first microtask after each selection, before
  // deferred hydration. No previous-scope text may enter the new scope.
  const switchTo=async(picker,label)=>{
    await page.click(picker)
    await page.evaluate(async target=>{
      const option=[...document.querySelectorAll("form button")].find(b=>b.textContent.includes(target)&&!b.hasAttribute("aria-expanded"))
      if(!option)throw Error("Missing option "+target)
      option.click()
      await Promise.resolve()
      document.querySelector("textarea")?.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))
    },label)
    await page.waitForSelector(home)
  }
  const project='form button[title="Choose the project for this chat"]'
  const agent='form button[aria-expanded]:not([title])'
  const empty=()=>page.waitForFunction(s=>document.querySelector(s)?.value==="",{},home)
  await switchTo(project,"Launch")
  await empty()
  await switchTo(project,"No project")
  await restored()
  await switchTo(agent,"Research")
  await empty()
  await switchTo(agent,"Chief")
  await restored()
  assert.deepEqual(writes,[])
  await page.waitForSelector(home)
  await page.focus(home)
  await page.keyboard.press("Enter")
  await page.waitForFunction(()=>document.body.innerText.includes("Check history"))
  await page.reload()
  await restored()
  assert.deepEqual(writes,["/api/conversations"])
  assert.equal(calls,0)
  // Only another deliberate Send may create a second conversation.
  await page.waitForSelector(home)
  await page.focus(home)
  await page.keyboard.press("Enter")
  await submitted.promise
  // New revision with the same trimmed text while the response is in flight.
  await page.keyboard.sendCharacter(" ")
  await page.keyboard.press("Backspace")
  await restored()
  deliver.resolve()
  await page.waitForFunction(()=>document.body.innerText.includes("Unsent memo for Fir"))
  for(const kind of ["identity","detail"]){
    hold={kind,release:Promise.withResolvers(),identity:Promise.withResolvers(),detail:Promise.withResolvers()}
    await page.reload()
    await hold[kind==="identity"?"detail":"identity"].promise
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
    assert.equal(await page.$('textarea[placeholder^="Message"]'),null)
    hold.release.resolve()
    await page.waitForFunction(()=>document.body.innerText.includes("Unsent memo for Fir"))
    await page.waitForSelector('textarea[placeholder^="Message"]')
    hold=null
  }
  await page.goto(origin+"/assistant")
  await restored()
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,["/api/conversations","/api/conversations","/api/chat/stream"])
  late={started:Promise.withResolvers(),release:Promise.withResolvers()}
  await page.focus(home)
  await page.keyboard.press("Enter")
  await late.started.promise
  await switchTo(agent,"Research")
  await empty()
  const result=page.waitForResponse(r=>r.url().endsWith("/api/conversations")&&r.request().method()==="POST")
  late.release.resolve()
  await (await result).text()
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  await switchTo(agent,"Chief")
  await restored()
  assert.equal(page.url(),origin+"/assistant")
  assert.equal(writes.filter(p=>p==="/api/chat/stream").length,1)
  assert.deepEqual(errors,[])
  assert.equal(calls,1)
  assert.equal((await db.query("select id from messages where role='user'")).rowCount,1)
  assert.equal((await db.query("select id from project_briefs")).rowCount,0)
})
