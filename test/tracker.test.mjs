import test from "node:test"
import assert from "node:assert/strict"
import { trackerDocument } from "../lib/tinker/tracker.ts"
import { checkedDocument } from "../lib/tinker/validate.ts"

const request = "Make me a Pipeline tracker of different Accelerator programs for Culper to tap into."
const html = trackerDocument(request)

test("Culper gets a self-contained accelerator tracker with real research leads and no invented application activity", () => {
  assert.ok(html)
  assert.equal(checkedDocument(html), html)
  assert.match(html, /<title>Culper · Accelerator pipeline<\/title>/)
  assert.match(html, /<meta name="dock-tracker" content="1">/)
  assert.match(html, /www.ycombinator.com/)
  assert.doesNotMatch(html, /Maya Chen/)
  assert.match(html, /Submitted/)
  assert.doesNotMatch(html, /localStorage|innerHTML|fetch\(/)
  assert.equal(trackerDocument(request + " <script>alert('injection')</script>"), null)
  assert.match(trackerDocument("Build me a pipeline for North & Pine"), /North &amp; Pine · Sales pipeline/)
})

test("business pipelines and CRM use appropriate stage names", () => {
  for (const prompt of ["Build me a pipeline", "Create a sales pipeline", "Build a simple CRM", "I need a partnership pipeline tracker"]) {
    const doc = trackerDocument(prompt)
    assert.ok(doc)
    assert.equal(checkedDocument(doc), doc)
    assert.match(doc, /Prospect/)
    assert.doesNotMatch(doc, /Culper/)
  }
})

test("ambiguous, unrelated and bespoke requests pass through to the regular builder", () => {
  for (const prompt of ["What is a CRM?", "Build a data pipeline", "Create an accelerator game",
    "Research accelerator programs for Culper", "Make my existing CRM purple",
    "Build a CRM with a map", "Build a CRM integration", "Build a CRM with verified contacts"]) {
    assert.equal(trackerDocument(prompt), null, prompt)
  }
})

// Set CHROME_BIN to exercise the same opaque-origin frame used by the Tinker canvas.
test("sandboxed edits, filtering, restoring and deleting", {skip: !process.env.CHROME_BIN}, async t => {
  const {default: puppeteer} = await import("puppeteer-core")
  const browser = await puppeteer.launch({executablePath:process.env.CHROME_BIN, headless:true, pipe:true})
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.setContent('<iframe sandbox="allow-scripts" width="340" height="520"></iframe>')
  await page.evaluate(doc => {
    window.saves = []
    window.onmessage = e => {
      if(e.data.action === "tracker-save") {
        window.saves.push(e.data.state)
        e.source.postMessage({action:"tracker-saved"}, "*")
      }
    }
    document.querySelector("iframe").srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'">' + doc
  }, trackerDocument("Build an accelerator pipeline"))
  const frame = await (await page.$("iframe")).contentFrame()
  await frame.waitForSelector("#add")
  assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true)
  await frame.click("#add")
  await frame.type("#name","Pilot Lab")
  await frame.type("#contact","Pat")
  await frame.select("#stage","2")
  await frame.click("#save")
  await frame.waitForFunction(() => document.querySelector("#warning").textContent === "Saved on canvas.")
  await frame.select('[aria-label="Stage for Pilot Lab"]',"2")
  await page.waitForFunction(() => window.saves.length === 2)
  assert.equal(await frame.$$eval(".row select", els=>els.length),4)
  await frame.select('[aria-label="Stage for Pilot Lab"]',"3")
  await frame.click('[aria-label="Edit Pilot Lab"]')
  await frame.type("#step","Interview prep")
  await frame.click("#save")
  await page.waitForFunction(() => window.saves.length === 4)
  await frame.select("#filter","1")
  assert.equal(await frame.$(".row select"),null)
  await frame.click(".empty button")
  await page.waitForFunction(() => window.saves.length === 4)
  const saved = JSON.parse(await page.evaluate(() => window.saves.at(-1)))
  assert.equal(saved.length,4)
  assert.equal(saved[0].stage,3)
  assert.equal(saved[0].step,"Interview prep")
  await frame.click('[aria-label="Edit Pilot Lab"]')
  await frame.click("#remove")
  await frame.click("#yes")
  await page.waitForFunction(() => JSON.parse(window.saves.at(-1)).length === 3)
  await page.evaluate(() => {
    const f = document.querySelector("iframe")
    f.onload = () => f.contentWindow.postMessage({action:"tracker-load",state:window.saves.at(-2)}, "*")
    f.srcdoc += " "
  })
  await frame.waitForSelector('[aria-label="Edit Pilot Lab"]')
  assert.equal(await frame.$eval('[aria-label="Stage for Pilot Lab"]',el => el.value),"3")
  assert.equal(await page.evaluate(() => window.saves.length),5)
  assert.deepEqual(errors,[])
})
