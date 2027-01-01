import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { INLINE_PREVIEW_SANDBOX } from "../lib/html-preview-pure.ts"
import { embeddedTypography } from "../lib/embedded-typography.ts"

function load(path, dependencies) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
    compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS },
  })
  const exports = {}
  runInNewContext(outputText, {
    exports, URL, Response, TextDecoder, process:{env:{}}, require:() => dependencies,
  })
  return exports
}

const token = "ab".repeat(32)
const origin = "https://dock.example"
const route = "/s/tinker"
const html = `<!doctype html><html><body>
  <button onclick="this.textContent=Number(this.textContent)+1">0</button>
  <input aria-label="Quantity" id="qty" type="number">
  <button id="calculate" onclick="document.querySelector('output').textContent='$'+(document.querySelector('#qty').valueAsNumber*12.5).toFixed(2)">Get total</button>
  <output></output>
  <img src="/unexpected-image">
  <script>fetch('/unexpected-request').catch(()=>{})</script>
</body></html>`
const viewer = readSharedTinker => load("app/s/tinker/route.ts", {
  embeddedTypography, INLINE_PREVIEW_SANDBOX, readSharedTinker,
})

test("only the exact Tinker viewer bypasses session auth", async () => {
  const {proxy} = load("proxy.ts", {NextResponse:{next:()=>200, json:(_, opts)=>opts.status}})
  for (const path of [route, route+"/more", "/s/tinker-admin", "/tinker", "/api/tinker/share"]) {
    assert.equal(await proxy({nextUrl:new URL(path, origin)}), path === route ? 200 : 503)
  }
})

test("read only accepts a bounded, same-origin capability and never echoes it", async () => {
  const reads = []
  const {GET, POST} = viewer(async (value, issuedAt) => {
    assert.equal(issuedAt, origin)
    reads.push(value)
    return value === token ? html : null
  })
  const read = (payload, fields={}, query="") => POST(new Request(origin + route + query, {
    method:"POST", headers:{"X-Tinker":"1", Origin:origin, "Content-Type":"application/json", ...fields},
    body:JSON.stringify(payload),
  }))
  for (const request of [
    read({token}, {Origin:"https://other.example"}), read({token}, {"X-Tinker":""}),
    read({token}, {"Content-Type":"text/plain"}), read({token}, {"Sec-Fetch-Site":"cross-site"}),
    read({token}, {}, "?test=1"), read({token:token.toUpperCase()}), read({token:"a".repeat(500)}),
    read({token,owner:"guest"}), read({token:token.slice(1)}), read(null),
  ]) assert.ok(!(await request).ok)
  assert.deepEqual(reads, [])
  const shell = await GET()
  const expired = await read({token:"0".repeat(64)})
  const artifact = await read({token})
  assert.equal(expired.status,404)
  assert.equal(await expired.text(),"")
  for (const res of [shell, expired, artifact]) {
    assert.match(res.headers.get("cache-control"),/no-store/)
    assert.equal(res.headers.get("referrer-policy"),"no-referrer")
    assert.match(res.headers.get("x-robots-tag"),/noindex/)
    assert.match(res.headers.get("content-security-policy"),/frame-ancestors 'none'/)
  }
  assert.ok(!(await shell.text()).includes(html))
  assert.deepEqual(await artifact.json(),{html})
  assert.deepEqual(reads, ["0".repeat(64),token])
})

test("a guest can use a fresh isolated copy; invalid and expired links never render it", {
  skip: !process.env.CHROME_PATH,
}, async t => {
  const {default:puppeteer} = await import("puppeteer-core")
  const requests = []
  let failure
  const {GET,POST} = viewer(async value => value === token ? html : null)
  const server = createServer(async (req,res) => {
    requests.push({url:req.url, method:req.method, cookie:req.headers.cookie})
    if (req.url !== route) return res.writeHead(404).end()
    if (req.method === "POST" && failure) return failure(res)
    const response = req.method === "GET" ? await GET() : await POST(new Request(url, {
      method:"POST", headers:req.headers, body:req, duplex:"half",
    }))
    res.writeHead(response.status,Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve))
  t.after(()=>server.close())
  const url = "http://127.0.0.1:"+server.address().port+route
  const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH,
    args:["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]})
  t.after(()=>browser.close())
  await browser.setCookie({name:"fixture",value:"session",url})
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  for (let i=0; i<2; i++) {
    if (i === 0) await page.goto(url+"#"+token)
    else {
      const reload = page.waitForResponse(res => res.url()===url && res.request().method()==="POST")
      await page.goto(url+"#"+token)
      await reload
    }
    const frame = await (await page.waitForSelector("iframe")).contentFrame()
    await frame.waitForSelector("button")
    assert.equal(page.url(),url)
    assert.equal(await frame.evaluate(()=>document.baseURI.includes("#") || document.referrer !== "" ||
      window.origin !== "null" || !!window.dockState),false)
    assert.equal(await frame.evaluate(()=>{
      try { return parent.document.body.textContent } catch { return "blocked" }
    }),"blocked")
    assert.equal(await frame.$eval("button",node=>node.textContent),"0")
    await frame.click("button")
    assert.equal(await frame.$eval("button",node=>node.textContent),"1")
    await page.evaluate(()=>{
      document.addEventListener("securitypolicyviolation",event=>{
        if (event.effectiveDirective==="frame-src") document.body.dataset.blocked="yes"
      })
    })
    await frame.evaluate(()=>{ location.assign(new URL("/unexpected-navigation",document.baseURI).href) })
    await page.waitForFunction(()=>document.body.dataset.blocked==="yes")
  }
  // A second link in the same tab must not leave the previous preview visible.
  for (const missing of ["bad", "0".repeat(64)]) {
    await page.goto(url+"#"+missing)
    await page.waitForFunction(title=>location.hash==="" && !document.querySelector("main").hidden &&
      document.querySelector("h1").textContent===title, {}, missing==="bad"?"Open the full link":"This preview isn’t available")
    assert.equal(await page.$("iframe"),null)
    assert.equal(await page.$("button:not([hidden])"),null)
    await page.goto("about:blank")
  }
  assert.equal(requests.filter(r=>r.method==="POST").length,3)
  // No automatic retry or stored capability. Each retry takes an explicit click.
  const waitToRetry = async () => {
    await page.waitForSelector("button:not([hidden])")
    assert.equal(page.url(),url)
    assert.equal(await page.evaluate(secret=>[document.documentElement.outerHTML,JSON.stringify(history.state),
      JSON.stringify(localStorage),JSON.stringify(sessionStorage)].some(s=>s.includes(secret)),token),false)
    assert.equal(await page.$("iframe"),null)
  }
  failure=res=>res.writeHead(503).end()
  await page.goto(url+"#"+token)
  await waitToRetry()
  assert.equal(requests.filter(r=>r.method==="POST").length,4)
  failure=undefined
  await page.setOfflineMode(true)
  await page.click("button")
  await waitToRetry()
  await page.setOfflineMode(false)
  await page.click("button")
  const recovered=await (await page.waitForSelector("iframe")).contentFrame()
  await recovered.waitForSelector("#qty")
  await recovered.type("#qty","8")
  await recovered.click("#calculate")
  assert.equal(await recovered.$eval("output",el=>el.textContent),"$100.00")
  assert.equal(requests.filter(r=>r.method==="POST").length,5)
  await page.reload()
  assert.equal(await page.$("iframe"),null)
  assert.equal(await page.$("button:not([hidden])"),null)
  // Simulate the page entering the back/forward cache while waiting to retry.
  failure=res=>res.writeHead(503).end()
  await page.goto(url+"#"+token)
  await waitToRetry()
  await page.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true}))
    dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}))
    document.querySelector("button").click()
  })
  assert.equal(await page.$("button:not([hidden])"),null)
  assert.equal(requests.filter(r=>r.method==="POST").length,6)
  for (const request of requests) {
    assert.equal(request.url,route)
    if (request.method==="POST") assert.equal(request.cookie,undefined)
  }
})
