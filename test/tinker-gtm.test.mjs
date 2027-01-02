import test from "node:test"
import assert from "node:assert/strict"
import { trackerDocument } from "../lib/tinker/tracker.ts"
import { checkedDocument } from "../lib/tinker/validate.ts"
import { sharedRows, readRecords } from "../lib/tinker/records.ts"

const prompt = "Spin up an internal GTM tracker."
const html = trackerDocument(prompt)
test("internal GTM requests get an editable, self-contained tracker without external access", () => {
  for (const text of [
    prompt, "Chief, spin up an internal GTM tracker", "an internal GTM tracker", "go-to-market tracker", "Build me a go-to-market tracker", "Please make a simple go to market tracker",
    "Create a GTM tracker with channels, goals, owners and due dates",
    "Put together a GTM tracker for North & Pine",
  ]) {
    const source = trackerDocument(text)
    assert.ok(source,text)
    assert.equal(checkedDocument(source), source)
    assert.match(source, /· GTM tracker<\/title>/)
    assert.match(source, /<meta name="dock-tracker" content="1">/)
    assert.doesNotMatch(source, /localStorage|innerHTML|fetch\(|src=|href=|Juniper Labs/)
  }
  assert.match(trackerDocument("Build a GTM tracker for North & Pine"),/North &amp; Pine · GTM tracker/)
})

test("requests beyond the instant GTM template still go to Builder", () => {
  for (const text of [
    "Design a GTM launch strategy", "Chief, an internal GTM tracker with retention", "Spin up an idea for folding lanterns",
    "Build me a landing page design", "Fix my GTM tracker", "What is a GTM tracker?",
    "Create a GTM tracker with revenue and weekly targets", "Make a GTM tracker using live HubSpot contacts",
    "Build a GTM tracker with a map", "Build a Go-To-Market tracker with Slack notifications",
    "Make an internal GTM tracker with an export button", "Spin up a GTM tracker for all our investors",
    'Create a GTM tracker <script>alert(1)</script>',
  ]) assert.equal(trackerDocument(text),null,text)
})

test("GTM sandbox starts with labeled examples, keeps real work and restores without sharing", {
  skip: !process.env.CHROME_BIN,
},async t=>{
  const {default:puppeteer}=await import("puppeteer-core")
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(4500)
  const errors=[]
  page.on("pageerror",e=>errors.push(e.message))
  await page.setViewport({width:960,height:740})
  await page.setContent('<iframe sandbox="allow-scripts" height="680" width="900"></iframe>')
  await page.evaluate(doc=>{
    const frame=document.querySelector("iframe")
    window.saves=[]
    window.onmessage=e=>{
      if(e.source!==frame.contentWindow||e.data.action!=="tracker-save")return
      window.saves.push(e.data.state)
      e.source.postMessage({action:"tracker-saved"},"*")
    }
    frame.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'">'+doc
  },html)
  const frame=await (await page.$("iframe")).contentFrame()
  await frame.waitForSelector("#add")
  for(const width of [900,720,550,390,320,610]){
    await page.$eval("iframe",(el,w)=>el.width=String(w),width)
    await frame.waitForFunction(w=>innerWidth===w,{},width)
    assert.ok(await frame.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      Array.from(document.querySelectorAll("#list,.row,.row button,nav,.tools")).every(n=>n.scrollWidth<=n.clientWidth)))
  }
  assert.equal(await frame.$$eval(".example",els=>els.length),3)
  assert.equal(await frame.$eval("nav",el=>el.hidden),true)
  assert.equal(await frame.$$eval(".samples",els=>els.length),1)
  assert.equal(await frame.$(".example .due"),null)
  assert.equal(await page.evaluate(()=>window.saves.length),0)
  await frame.click("button[data-smoke]")
  await frame.type("#name","Pilot group")
  await frame.type("#owner","Alex")
  await frame.type("#channel","Events")
  await frame.type("#goal","10 demos")
  await frame.type("#step","Invite customers")
  await frame.click("#save")
  await frame.waitForFunction(()=>document.querySelector("#warning").textContent==="Saved on canvas.")
  const initial=JSON.parse(await page.evaluate(()=>window.saves[0]))
  assert.deepEqual(initial.filter(r=>!r.example).map(r=>r.name),["Pilot group"])
  assert.equal(initial.filter(r=>r.example).length,3)
  // Use the exact sandbox save, including examples, behind an explicit crew grant.
  const crewNames=async()=>{
    const canvasId="00000000-0000-4000-8000-000000000001"
    const card={id:"tool",name:"GTM",kind:"html",html,crewRead:true,trackerState:await page.evaluate(()=>window.saves.at(-1))}
    const db={
      from(){return this}, select(){return this}, eq(){return this}, order(){return this},
      limit(){return {data:[{conversation_id:canvasId,snapshot:{items:[card]}}]}},
    }
    const result=await readRecords(db,{workspaceId:"ws",ownerId:"owner"},{canvasId})
    return result.tools[0].records.map(r=>r.name)
  }
  assert.deepEqual(await crewNames(),["Pilot group"])
  assert.equal(await frame.$eval(".row strong",el=>el.textContent),"Pilot group")
  assert.deepEqual(await frame.$$eval("nav b",els=>els.map(el=>el.textContent)),["1","1","0","0"])
  await frame.click("nav button:nth-child(2)")
  assert.equal(await frame.$(".example"),null)
  await frame.click("nav button:first-child")
  await frame.click(".row .step")
  assert.equal(await frame.$eval("#step",el=>el===document.activeElement && el.value),"Invite customers")
  await frame.click("#cancel")
  assert.equal(await page.evaluate(()=>window.saves.length),1)
  await frame.select('[aria-label="Stage for Pilot group"]',"2")
  await frame.click('[aria-label="Edit Launch demo"]')
  await frame.$eval("#name",el=>el.select())
  await frame.type("#name","Video")
  assert.equal(await frame.$eval("#save",el=>el.textContent),"Save as my initiative")
  await frame.click("#save")
  await page.waitForFunction(()=>window.saves.length===3)
  const edited=JSON.parse(await page.evaluate(()=>window.saves.at(-1)))
  assert.deepEqual(edited.filter(r=>!r.example).map(r=>r.name),["Pilot group","Video"])
  assert.deepEqual(await crewNames(),["Pilot group","Video"])
  await frame.click("#clear")
  await frame.click("#yes")
  await page.waitForFunction(()=>window.saves.length===4)
  const state=await page.evaluate(()=>window.saves.at(-1))
  const rows=JSON.parse(state)
  assert.deepEqual(rows.map(r=>r.name),["Pilot group","Video"])
  assert.deepEqual(rows[0],{name:"Pilot group",owner:"Alex",channel:"Events",goal:"10 demos",step:"Invite customers",stage:2,date:"",notes:"",example:false})
  assert.equal(sharedRows({id:"tool",kind:"html",html,trackerState:state}),null)
  await page.evaluate(()=>{
    const f=document.querySelector("iframe")
    f.onload=()=>f.contentWindow.postMessage({action:"tracker-load",state:window.saves.at(-1)},"*")
    f.srcdoc+=" "
  })
  await frame.waitForSelector('[aria-label="Edit Pilot group"]')
  await frame.type("#search","events")
  assert.equal(await frame.$$eval(".row strong",els=>els.map(el=>el.textContent).join(",")),"Pilot group")
  assert.equal(await frame.$eval('[aria-label="Stage for Pilot group"]',el=>el.value),"2")
  assert.equal(await page.evaluate(()=>window.saves.length),4)
  assert.deepEqual(errors,[])
})
