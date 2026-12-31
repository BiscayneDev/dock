import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {embeddedTypography} from "../lib/embedded-typography.ts"

// Exercise the embedded canvas and its ordinary board hooks. The surrounding
// window acts as Chief, and the fake server records requests without a model.
test("only an explicit click in the current first-draft review may submit a new job",{
  skip:!process.env.CHROME_BIN,timeout:30000,
},async t=>{
  const {default:puppeteer}=await import("puppeteer-core")
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  await page.setViewport({width:630,height:655})
  page.setDefaultTimeout(3500)
  const read=file=>readFileSync(new URL("../app/tinker/"+file,import.meta.url),"utf8")
  const scope="c".repeat(64)
  const typography=await embeddedTypography()
  const canvas=read("canvas.html")
    .replace("<style>",()=>"<style>"+typography)
    .replace("/*BOARD*/",()=>read("sync.mjs").replace("export function syncCanvas","function syncCanvas"))
    .replace("/*SCOPE*/null",JSON.stringify(scope)).replace("const queuedBuilds=0","const queuedBuilds=125")
  const builds=[],errors=[]
  let boardStatus=200
  page.on("pageerror",e=>errors.push(e.message))
  page.on("dialog",d=>{errors.push(d.message());void d.dismiss()})
  await page.setRequestInterception(true)
  page.on("request",q=>{
    const {pathname}=new URL(q.url())
    const json=(data,status=200)=>q.respond({contentType:"application/json",body:JSON.stringify(data),status})
    if(pathname==="/")return q.respond({contentType:"text/html",body:`
      <style>body{margin:0}iframe{width:100%;height:100%;border:0}</style>
      <script>window.events=[];window.onmessage=e=>events.push(e.data)</script>
      <iframe src="/tinker?thread=draft"></iframe>`})
    if(pathname==="/tinker")return q.respond({contentType:"text/html",body:canvas})
    if(pathname==="/tinker/board")return json({scope,revision:0},boardStatus)
    if(pathname==="/tinker/runs"){
      const body=JSON.parse(q.postData())
      if(body.action==="prepare")return json({available:false})
      if(body.action==="build")builds.push(body.input)
      return json({},503)
    }
    return json({})
  })
  await page.goto("https://fixture.invalid/")
  const frame=await (await page.waitForSelector("iframe")).contentFrame()
  const send=(action,id,prompt)=>page.evaluate(data=>frames[0].postMessage(data,location.origin),{scope,action,id,prompt,fresh:true})
  const event=(name,id)=>page.waitForFunction((name,id)=>events.some(e=>e.event===name&&e.id===id),{},name,id)
  const prompt="Spin up an idea for folding lanterns"
  async function start(id,brief=prompt){
    await send("create",id,brief)
    await event("review",id)
    await frame.waitForSelector("#buildDraft",{visible:true})
    assert.equal(await frame.$eval("#draftBrief",el=>el.textContent),brief)
    assert.match(await frame.$eval("#draftBudget",el=>el.textContent),/\$1\.25/)
  }
  await page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.text==="Synced"))
  await start("edit")
  await frame.evaluate(()=>document.fonts.ready.then(()=>undefined))
  assert.match(await frame.$eval("#draftBrief",el=>getComputedStyle(el).fontFamily),/^DockGeist/)
  if(process.env.TINKER_PROOF)await page.screenshot({path:process.env.TINKER_PROOF+"/first-review.png"})
  await page.keyboard.press("Enter")
  await frame.$eval("#buildDraft",el=>el.click()) // script click cannot fund a run
  await send("dismissReview","previous")
  await frame.click("#editDraft")
  await event("failed","edit")
  await start("escape","Create a page called <b>Draft</b>")
  await page.keyboard.press("Escape")
  await event("failed","escape")
  await start("chat")
  await send("dismissReview","chat")
  await event("failed","chat")
  await start("abort")
  await send("stop","abort")
  await event("failed","abort")
  await start("offline")
  boardStatus=503
  await send("sync","offline")
  await event("failed","offline")
  boardStatus=200
  await page.evaluate(()=>{window.events=[]})
  await send("sync","resume")
  await page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.text==="Synced"))
  assert.equal(builds.length,0)
  await start("accept")
  await frame.click("#buildDraft",{clickCount:2})
  await event("failed","accept") // intentional simulated server failure
  assert.deepEqual(builds,[{prompt,budgetCents:125}])
  await start("revoked")
  boardStatus=403
  await send("sync","revoked")
  await page.waitForFunction(()=>events.some(e=>e.event==="sync"&&e.revoked))
  await frame.waitForSelector("#draftReview",{hidden:true})
  assert.equal(builds.length,1)
  assert.deepEqual(errors,[])
})
