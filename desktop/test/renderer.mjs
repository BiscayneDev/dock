// Linux-only renderer companion to offline.py. No CLI or remote pages.
import puppeteer from "puppeteer-core"
import chromium from "@sparticuz/chromium"
import fs from "node:fs"
import assert from "node:assert/strict"
import {pathToFileURL} from "node:url"
const root = process.argv[2]
let raw = fs.readFileSync(root+"/seed.json","utf8")
const js = fs.readFileSync(new URL("offline.js",import.meta.url),"utf8")
const browser = await puppeteer.launch({executablePath:await chromium.executablePath(),args:["--no-sandbox","--disable-gpu"]})
try {
  for (const saves of [3,0]) {
    const page = await browser.newPage()
    await page.setViewport({width:1160,height:760,deviceScaleFactor:2})
    await page.setRequestInterception(true)
    page.on("request",r=>r.url().startsWith("file:") ? r.continue() : r.abort())
    const errors = []
    page.on("pageerror",e=>errors.push(e.message))
    let visits = 0
    await page.exposeFunction("fixtureSession",async (tool,goal)=>{
      assert.equal(tool,"codex")
      assert.equal(goal,visits===0?"Project: Kestrel Paper\nCompare two recycled paper samples on Friday.":"Review the paper sample plan.")
      if (process.env.DOCK_FIXTURE_SHOT && visits===0) {
        await page.screenshot({path:process.env.DOCK_FIXTURE_SHOT})
      }
      const session = await browser.newPage()
      await session.setContent("<title>Fictional Codex session</title>")
      await session.bringToFront()
      await session.close()
      await page.bringToFront()
      visits++
      return true
    })
    await page.evaluateOnNewDocument(raw=>{
      window.calls = []
      let armed = false, visits = 0
      window.webkit = {messageHandlers:{dock:{postMessage:async ({action,data,tool,goal})=>{
        window.calls.push(action)
        if(action==="load")return raw
        if(action==="save"){raw=data;return true}
        if(action==="models")return []
        if(action==="machine")return {memory:16}
        if(action==="inventory")return [{name:"fixture",bytes:1000000}]
        if(action==="provider")return tool==="codex"?"account":"signin"
        if(action==="armFixture"){armed=true;return true}
        if(action==="visits")return visits
        if(action==="launchTool" && armed){
          armed=false
          await window.fixtureSession(tool,goal)
          visits++
          return {kind:"terminalOpened",tool}
        }
        if(action==="closePower")return true
        if(action==="workspaceRoute" || action==="resumeWorkspace")return true
        throw Error(action)
      }}}}
    },raw)
    await page.goto(pathToFileURL(root+"/index.html").href)
    const families = await page.evaluate(async()=>{
      const loaded = await Promise.all(["590 36px DockGeist","400 14px DockMono"].map(font=>document.fonts.load(font)))
      await document.fonts.ready
      return [getComputedStyle(document.body).fontFamily.split(",")[0], ...loaded.map(faces=>faces[0]?.family)]
    })
    assert.deepEqual(families,["DockGeist","DockGeist","DockMono"])
    assert.equal(await page.evaluate("(async()=>{"+js+"})()"),"recovered")
    await page.evaluate(async()=>{
      await act("chat")
      document.querySelector("#question").value = "Unsent fixture"
    })
    for (const width of [1100,1099,890,1160]) {
      await page.setViewport({width,height:width===890?620:760,deviceScaleFactor:2})
      await page.waitForFunction(w=>{
        const send = document.querySelector('[data-act="send"]')
        const box = send.getBoundingClientRect()
        return innerWidth === w && send.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))
      },{timeout:2500},width)
      assert.equal(await page.$eval("#question",el=>el.value),"Unsent fixture")
    }
    await page.evaluate(()=>act("brief"))
    await page.evaluate(()=>window.dispatchEvent(new Event("dock-return")))
    raw = await page.evaluate(()=>window.webkit.messageHandlers.dock.postMessage({action:"load"}))
    const calls = await page.evaluate(()=>window.calls)
    assert.deepEqual(errors,[])
    assert.deepEqual(calls.filter(x=>!["load","save","visits"].includes(x)),saves ?
      ["models","machine","inventory","provider","provider","armFixture","launchTool","closePower","armFixture","launchTool"] : ["models"])
    assert.equal(calls.filter(x=>x==="save").length,saves)
    assert.equal(visits,saves ? 2 : 0)
    // Navigation must carry only a fixed destination, even with a project selected.
    const navigation = await page.evaluate(async()=>{
      const requests = []
      window.webkit.messageHandlers.dock.postMessage = async payload=>{ requests.push(payload);return true }
      for (const name of ["home","inbox","work","unknown"]) await act("workspaceRoute:"+name)
      await act("resumeWorkspace")
      return requests
    })
    assert.deepEqual(navigation,[
      ...["/home","/inbox","/work"].map(path=>({action:"workspaceRoute",path})),
      {action:"resumeWorkspace"},
    ])
    console.log({saves,visits,navigation})
    await page.close()
  }
  fs.writeFileSync(root+"/actual.json",raw)
  const page = await browser.newPage()
  await page.setViewport({width:1160,height:760,deviceScaleFactor:2})
  await page.setRequestInterception(true)
  page.on("request",r=>r.url().startsWith("file:") ? r.continue() : r.abort())
  const errors=[]
  page.on("pageerror",e=>errors.push(e.message))
  await page.evaluateOnNewDocument(raw=>{
    window.launches=[]
    window.fixtureResponse=null
    window.releaseLaunch=null
    window.webkit={messageHandlers:{dock:{postMessage:async payload=>{
      const {action,data}=payload
      if(action==="load")return raw
      if(action==="save"){raw=data;return true}
      if(action==="models")return []
      if(action==="launchTool"){
        window.launches.push(payload)
        return await new Promise(resolve=>window.releaseLaunch=()=>resolve(window.fixtureResponse))
      }
      throw Error("Unexpected native call: "+action)
    }}}}
  },raw)
  await page.goto(pathToFileURL(root+"/index.html").href)
  await page.waitForSelector('[data-act="chat"]')
  await page.click('[data-act="chat"]')
  const draft="Review the research plan."
  await page.$eval("#question",el=>{el.value="";el.dispatchEvent(new Event("input",{bubbles:true}))})
  await page.type("#question",draft)
  const initialMessages=await page.$eval(".thread",el=>el.innerText)
  assert.equal(await page.$eval("#chiefExecution",el=>el.value),"local")
  const choose=tool=>page.select("#chiefExecution",tool)
  const status=()=>page.$eval(".handoffNotice",el=>el.innerText)
  const check=async(tool,receipt,expected,n)=>{
    await choose(tool)
    assert.equal(await page.$eval("#question",el=>el.value),draft)
    await page.evaluate(receipt=>{window.fixtureResponse=receipt},receipt)
    await page.click('[data-act="send"]')
    await page.waitForFunction(()=>typeof window.releaseLaunch==="function")
    assert.equal(await page.$eval("#chiefExecution",el=>el.disabled),true)
    await page.keyboard.press("Enter")
    const launch=await page.evaluate(()=>window.launches)
    assert.equal(launch.length,n)
    assert.deepEqual(launch.at(-1),{action:"launchTool",tool,goal:draft})
    await page.evaluate(()=>{window.releaseLaunch();window.releaseLaunch=null})
    await page.waitForFunction(expected=>document.querySelector(".handoffNotice")?.innerText.includes(expected),{},expected)
    assert.equal(await page.$eval("#question",el=>el.value),draft)
    assert.equal(await page.$eval(".thread",el=>el.innerText),initialMessages)
    assert.ok((await status()).includes(expected))
  }
  await check("codex",{kind:"cancelled",tool:"codex"},"No task was sent",1)
  await check("claude",{kind:"setupOpened",tool:"claude"},"setup opened",2)
  await check("codex",{kind:"terminalOpened",tool:"claude"},"Couldn’t confirm",3)
  await check("codex",{kind:"terminalOpened",tool:"codex"},"No result has been received",4)
  await check("claude",{kind:"terminalOpened",tool:"claude"},"Claude Code terminal opened",5)
  if(process.env.DOCK_CHIEF_HANDOFF_SHOT)await page.screenshot({path:process.env.DOCK_CHIEF_HANDOFF_SHOT})
  for(const width of [890,1099,1100,1160]){
    await page.setViewport({width,height:width===890?620:760,deviceScaleFactor:2})
    await page.waitForFunction(()=>{
      const button=document.querySelector('[data-act="send"]')
      const box=button.getBoundingClientRect()
      return box.bottom<=innerHeight+1 && button.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))
    })
  }
  await page.$eval("#question",el=>{el.value="Review this offline";el.dispatchEvent(new Event("input",{bubbles:true}))})
  await page.click('[data-act="send"]')
  await page.waitForFunction(()=>document.querySelector(".handoffNotice")?.innerText.includes("stay local"))
  assert.equal(await page.evaluate(()=>window.launches.length),5)
  await page.select("#chiefExecution","local")
  assert.equal(await page.$eval("#question",el=>el.value),"Review this offline")
  assert.equal(await page.$eval(".thread",el=>el.innerText),initialMessages)
  assert.deepEqual(errors,[])
  console.log("Local Chief handoff: exact draft, five native dispositions, no reply invented, no launch for offline intent, four viewport widths.")
  await page.close()
} finally {await browser.close()}
