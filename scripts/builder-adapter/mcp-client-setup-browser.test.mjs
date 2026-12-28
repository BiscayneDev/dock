// Disposable browser fixture through the real Settings page and AgentAccessCard.
// No real accounts, tokens, clipboard writes, calls to Dock or other network destinations.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import puppeteer from "puppeteer-core"
import tailwind from "@tailwindcss/postcss"
import postcss from "postcss"

const origin = "http://127.0.0.1:4561"
const fixtureToken = "dock-report-v2_" + "x".repeat(43)
const legacyToken = "dock_" + "a".repeat(43)
const mock = {
  "next/navigation": `export const useSearchParams=()=>new URLSearchParams(location.search),
    useRouter=()=>({replace:()=>{}})`,
  "next/link": `export default function Link({children,href}){return <a href={href}>{children}</a>}`,
}
for (const name of ["DevicesSection","InvitesSection","MembersSection","ConnectDinghyCard",
  "ShipyardConnectCard","GoogleConnectCard","GitHubConnectCard","PayBoxConnectCard","CommerceConnectCard","ListenersPanel"]) {
  mock["@/components/settings/" + name] = "export default function Stub(){return null}"
}

test("desktop Settings → Connections makes a report-only setup copy-ready without exposing its credential", async () => {
  if (!process.env.CHROME_PATH) throw Error("Set CHROME_PATH to the disposable Chromium executable")
  const bundle = await build({
    bundle: true, write: false, jsx: "automatic",
    define: {"process.env.NODE_ENV": '"production"'},
    plugins: [{name:"offline",setup(b) {
      b.onResolve({filter:/.*/}, ({path}) => Object.hasOwn(mock,path) ? {path,namespace:"lab"} : undefined)
      b.onLoad({filter:/.*/,namespace:"lab"}, ({path}) => ({ contents: mock[path], loader: "jsx", resolveDir:process.cwd() }))
    }}],
    stdin: {loader:"tsx",resolveDir:process.cwd(),contents:`
      import {createRoot} from "react-dom/client"
      import SettingsPage from "./app/settings/page"
      createRoot(document.querySelector("main")).render(<SettingsPage />)
    `},
  })
  const compiled = await postcss([tailwind({base:process.cwd()})]).process(readFileSync("app/globals.css","utf8"), {from:"app/globals.css"})
  const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage"]})
  try {
    for (const width of [890,1160,1440]) {
      const page = await browser.newPage()
      const errors=[], requests=[]
      let wrong = false
      await page.setViewport({width,height:760})
      await page.evaluateOnNewDocument(() => {
        window.copiedValues = []
        Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copiedValues.push(value)}})
      })
      page.on("pageerror",error=>errors.push(error.message))
      await page.setRequestInterception(true)
      page.on("request",r=>{
        const url=new URL(r.url())
        if (url.protocol==="data:") return r.continue()
        if (url.origin===origin && url.pathname==="/settings") {
          return r.respond({contentType:"text/html",body:'<div class="dock-workspace flex min-h-screen"><aside style="width:216px;flex-shrink:0"></aside><main class="min-w-0 flex-1 overflow-y-auto p-4 md:p-6"></main></div>'})
        }
        if (url.origin===origin && url.pathname==="/api/agent-tokens") {
          if (r.method()==="GET") return r.respond({contentType:"application/json",body:'{"tokens":[]}'})
          if (r.method()==="POST") {
            const input=JSON.parse(r.postData())
            requests.push(input)
            const report=input.scopes.join()==="report"
            const scopes=wrong?["read"]:input.scopes
            const token=report&&!wrong?fixtureToken:legacyToken
            return r.respond({status:201,contentType:"application/json",body:JSON.stringify({
              token,record:{id:"fixture-token-"+requests.length,label:"Codex",scopes,created_at:"2026-12-27T00:00:00Z"},
              mcp:{url:"https://wrong.invalid/api/mcp",header:"Bearer "+token},
            })})
          }
        }
        // CSS may refer to decorative image assets; never fetch them externally.
        if (url.origin===origin && r.method()==="GET") return r.respond({status:404,body:""})
        errors.push("Unexpected request "+r.method()+" "+r.url())
        return r.abort()
      })
      const click = async name => {
        const target = await page.waitForFunction(name=>[...document.querySelectorAll("button")].some(b=>b.textContent?.trim()===name),{},name)
        await target.dispose()
        await page.evaluate(name=>[...document.querySelectorAll("button")].find(b=>b.textContent?.trim()===name).click(),name)
      }
      const visible=(value)=>page.evaluate(value=>document.body.textContent.includes(value),value)
      const waitText=(value)=>page.waitForFunction(v=>document.body.textContent.includes(v),{},value)
      await page.goto(origin+"/settings?tab=connections")
      await page.addStyleTag({content:compiled.css})
      await page.addScriptTag({content:bundle.outputFiles[0].text})
      await waitText("No agent tokens yet.")
      await page.evaluate(()=>document.querySelectorAll('input[type="checkbox"]')[0].click())
      await page.evaluate(()=>document.querySelectorAll('input[type="checkbox"]')[1].click())
      assert.equal(await page.$eval('input[type="checkbox"]',e=>e.disabled&& !e.checked),true)
      await click("Create token")
      await waitText("Connect your client")
      assert.deepEqual(requests,[{label:"Codex",scopes:["report"]}])
      assert.equal(await visible(fixtureToken),false)
      assert.equal(await visible("wrong.invalid"),false)
      assert.equal(await visible("venture"),true)
      assert.equal(await page.$eval('a[href="/work?tab=board"]',a=>a.textContent),"Work → Board")
      await page.evaluate(()=>[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Copy config").focus())
      await page.keyboard.press("Enter")
      await waitText("Configuration copied.")
      let values=await page.evaluate(()=>window.copiedValues)
      assert.ok(values[0].includes(origin+"/api/mcp"))
      assert.ok(values[0].includes('enabled_tools = ["dock_report_pr"]'))
      assert.ok(values[0].includes('default_tools_approval_mode = "prompt"'))
      assert.ok(!values[0].includes(fixtureToken))
      await click("Copy token")
      await waitText("Token copied.")
      values=await page.evaluate(()=>window.copiedValues)
      assert.equal(values[1],fixtureToken)
      await click("Show token")
      await waitText(fixtureToken)
      await click("Hide token")
      assert.equal(await visible(fixtureToken),false)
      for(const client of ["Claude Code","Hermes"]) {
        await page.select("select",client)
        await page.waitForFunction(()=>document.querySelector("pre").textContent.includes("Bearer ${DOCK_REPORT_TOKEN}"))
        assert.equal(await page.$eval("pre",e=>e.textContent.includes("dock-report-v2_")),false)
        await click("Copy config")
        await waitText("Configuration copied.")
        const copied=await page.evaluate(()=>window.copiedValues.at(-1))
        assert.ok(copied.includes("Bearer ${DOCK_REPORT_TOKEN}") && !copied.includes(fixtureToken))
      }
      const layout=await page.evaluate(()=>{
        const pre=document.querySelector("pre")
        const controls=[...document.querySelectorAll("select,button")]
        return { overflow:document.documentElement.scrollWidth>innerWidth, clipped:
           controls.some(e=>{const r=e.getBoundingClientRect();return r.width>0&&(r.left<0||r.right>innerWidth)}),
           preWidth:pre.getBoundingClientRect().width, parentWidth:pre.parentElement.getBoundingClientRect().width }
      })
      assert.equal(layout.overflow,false)
      assert.equal(layout.clipped,false)
      assert.ok(layout.preWidth<=layout.parentWidth)
      await click("Show token")
      await click("Done")
      await page.waitForFunction(()=>!document.body.textContent.includes("Connect your client"))
      assert.equal(await visible(fixtureToken),false)
      // New read-only token preserves the old client setup without report tools.
      await page.evaluate(()=>document.querySelectorAll('input[type="checkbox"]')[1].click())
      await click("Create token")
      await waitText("Connect your client")
      assert.deepEqual(requests[1].scopes,["read"])
      await page.select("select","Codex")
      await page.waitForFunction(()=>document.querySelector("pre").textContent.includes("DOCK_MCP_TOKEN"))
      assert.equal(await page.$eval("pre",e=>e.textContent.includes("dock_report_pr")),false)
      await click("Done")
      // A stale server that issues a read token for report-only must not display it.
      wrong=true
      await page.evaluate(()=>document.querySelectorAll('input[type="checkbox"]')[1].click())
      await click("Create token")
      await waitText("Revoke the unexpected token before retrying.")
      assert.equal(await visible(legacyToken),false)
      assert.deepEqual(errors,[])
      await page.close()
    }
  } finally { await browser.close() }
})
