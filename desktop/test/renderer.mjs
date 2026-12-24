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
      assert.equal(goal,"Project: Kestrel Paper\nCompare two recycled paper samples on Friday.")
      if (process.env.DOCK_FIXTURE_SHOT) {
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
          return true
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
      ["models","machine","inventory","provider","provider","armFixture","launchTool","closePower"] : ["models"])
    assert.equal(calls.filter(x=>x==="save").length,saves)
    assert.equal(visits,saves ? 1 : 0)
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
} finally {await browser.close()}
