// Run from Dock with esbuild on NODE_PATH and Chrome installed. All requests are synthetic.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import puppeteer from 'puppeteer-core'

const req = createRequire(import.meta.url)
let esbuildMod
try {
  esbuildMod = req('esbuild')
} catch (err) {
  const fallback = ['/Users/halseyhuth/dinghy/node_modules/esbuild', '/opt/homebrew/lib/node_modules/esbuild'].find(existsSync)
  if (!fallback) throw err
  esbuildMod = req(fallback)
}
const { build } = esbuildMod
const bundle = await build({
  bundle: true, write: false, jsx: 'automatic',
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { StrictMode } from 'react'
    import { createRoot } from 'react-dom/client'
    import { ArtifactReview } from './components/artifacts/ArtifactReview'
    const root = createRoot(document.querySelector('main'))
    window.reads = []
    window.saved = []
    window.posts = []
    window.pushes = []
    window.pending = []
    let latest = 2
    const landingBinding = {
      productRepo: 'acme/app',
      landingRepo: 'acme/site',
      targetPath: 'public/landing.html',
      liveUrl: 'https://acme.com',
    }
    window.fetch = async (url, init = {}) => {
      const [path, query] = url.split('?')
      if (path === '/api/inbox/artifacts/sample/push') {
        const body = JSON.parse(init.body)
        window.pushes.push(body)
        return Response.json({
          ok: true,
          decisionId: 'dec-123',
          artifactRef: 'github:pr:acme/site#dock/landing-sync-v' + body.version + '-abcd1234',
          artifactHash: 'a'.repeat(64),
          repo: 'acme/site',
          targetPath: body.targetPath || 'public/landing.html',
          branchName: 'dock/landing-sync-v' + body.version + '-abcd1234',
          reused: false,
        })
      }
      if (path !== '/api/inbox/artifacts/sample') throw Error(path)
      if (!init.method) window.reads.push(url)
      const version = Number(new URLSearchParams(query).get('version')) || latest
      if (window.failRefresh && !query && !init.method) {
        window.failRefresh = false
        return new Response(null, {status:503})
      }
      if (query || init.method === 'POST') {
        if (!query) posts.push(JSON.parse(init.body))
        const status = await new Promise(resolve => pending.push({ resolve, signal: init.signal }))
        if (status === 409 || (!query && status === 200)) latest++
        if (status !== 200) return new Response(null, { status })
      }
      const v = query && !window.wrongVersion ? version : latest
      return Response.json({ id:window.wrongId ? 'other' : 'sample', title:'Field Notes',
        version:v, html:'<!doctype html><style>body{margin:7%;background:#f7f5ed;color:#15382e;font:16px system-ui}h1{font:normal clamp(48px,10vw,120px)/.96 Georgia;letter-spacing:-.06em;margin:16vh 0 24px}header{border-bottom:1px solid;padding-bottom:16px;font:12px monospace}button{background:#15382e;color:white;border:0;border-radius:40px;padding:14px 22px}</style><header>FIELD NOTES &nbsp; / &nbsp; Draft '+v+'</header><h1>Out of<br>the office.</h1><button>Read the journal →</button>',
        history:Array.from({length:v}, (_,i)=>({version:i+1,note:'Make the headline feel more editorial. Keep the green.'})),
        landingBinding })
    }
    window.renderReview = pinnedVersion => root.render(<StrictMode>
      <ArtifactReview id="sample" pinnedVersion={pinnedVersion} onClose={()=>root.render(null)}
        onSaved={v=>saved.push(v)} />
    </StrictMode>)
    window.renderReview()
  ` },
})
const { css } = await postcss([tailwind()]).process(
  '@import "tailwindcss" source(none); @source "../components/artifacts/ArtifactReview.tsx";',
  { from: 'app/globals.css' },
)
const browser = await puppeteer.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  await page.setContent('<!doctype html><main></main>')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const preview = v => page.waitForFunction(n => document.querySelector('dialog:modal iframe')?.srcdoc.includes('Draft '+n), {}, v)
  const finish = async status => {
    await page.waitForFunction(() => window.pending.length)
    await page.evaluate(code => window.pending.shift().resolve(code), status)
  }
  const clickButtonByText = label =>
    page.evaluate(text => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
      if (!btn) throw new Error('Missing button: ' + text)
      btn.click()
    }, label)

  await preview(2)
  assert.equal(await page.$eval('iframe', el => el.getAttribute('sandbox')), 'allow-scripts')
  assert.match(await page.$eval('iframe', el => el.srcdoc), /img-src data:;/)
  for (const [width,height] of [[1440,900],[890,620],[1099,760],[1100,760],[390,844],[360,720],[1024,768]]) {
    if (process.env.DESKTOP_ONLY && width < 890) continue
    await page.setViewport({ width,height })
    if (process.env.REVIEW_SHOTS) await page.screenshot({ path: `${process.env.REVIEW_SHOTS}/review-${width}.png` })
    assert.ok(await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect()
      const d = box('dialog'), f = box('iframe'), t = box('textarea')
      return d.width === innerWidth && d.height === innerHeight && f.height > innerHeight/2 &&
        document.querySelector('dialog').scrollWidth <= innerWidth && box('button[type=submit]').bottom <= innerHeight &&
        (innerWidth < 890 ? t.top >= f.bottom : t.left >= f.right && f.width > innerWidth * .6)
    }), `layout ${width}`)
  }

  // Viewport switcher (Desktop <-> 390px) at 1440x900
  await page.setViewport({ width: 1440, height: 900 })
  if (!process.env.DESKTOP_ONLY) {
    await clickButtonByText('390px')
    assert.ok(await page.evaluate(() => document.querySelector('iframe').getBoundingClientRect().width <= 392), 'mobile viewport narrows iframe <= 392px')
    await clickButtonByText('Desktop')
    assert.ok(await page.evaluate(() => document.querySelector('iframe').getBoundingClientRect().width > innerWidth * 0.6), 'desktop viewport restores iframe > 0.6 * innerWidth')
  }

  // GitHub PR staging rail on v2
  await clickButtonByText('Stage GitHub PR')
  await page.waitForSelector('input[aria-label="Target repository"]')
  assert.equal(await page.$eval('input[aria-label="Target repository"]', el => el.value), 'acme/site')
  assert.equal(await page.$eval('input[aria-label="Target repository"]', el => el.readOnly), true)
  assert.equal(await page.$eval('input[aria-label="Target file path"]', el => el.value), 'public/landing.html')
  await clickButtonByText('Create draft PR in Inbox')
  await page.waitForSelector('a[href="/inbox?d=dec-123"]')
  assert.deepEqual(await page.evaluate(() => window.pushes), [{ version: 2, targetPath: 'public/landing.html' }])
  assert.ok(await page.evaluate(() => {
    const dlg = document.querySelector('dialog')
    return dlg.scrollWidth <= innerWidth && !/[\p{Extended_Pictographic}]/u.test(document.body.innerText)
  }), 'zero horizontal overflow and zero decorative emoji')

  const select = 'select[aria-label="Version"]'
  const send = 'button[type=submit]'
  const draft = 'Make the headline shorter'
  assert.ok(await page.$eval(send, b => b.disabled))
  await page.type('textarea', draft)
  // A failed dropdown read must not expose another version or any edits.
  const writesBefore = await page.evaluate(()=>[window.posts,window.pushes,window.saved])
  await page.select(select,'1')
  await finish(404)
  await page.waitForSelector('dialog [role=alert]')
  const failedRead = await page.evaluate(()=>({
    selection:document.querySelector('dialog select').value,
    preview:!!document.querySelector('dialog iframe'),
    edits:!!document.querySelector('dialog form,dialog textarea,dialog aside'),
  }))
  assert.deepEqual(failedRead,{selection:'1',preview:false,edits:false})
  await clickButtonByText('Retry')
  await finish(200)
  await preview(1)
  assert.equal(await page.evaluate(()=>window.reads.at(-1)),'/api/inbox/artifacts/sample?version=1')
  await page.select(select,'2')
  await preview(2)
  assert.equal(await page.$eval('textarea',t=>t.value),draft)
  assert.deepEqual(await page.evaluate(()=>[window.posts,window.pushes,window.saved]),writesBefore)
  await page.select(select, '1')
  await page.waitForFunction(() => window.pending.length)
  await page.select(select, '2')
  await page.waitForFunction(() => window.pending[0].signal.aborted)
  await finish(200)
  await preview(2)
  await page.select(select, '1')
  await finish(200)
  await preview(1)
  assert.equal(await page.$('textarea:not(:disabled):not([readonly])'), null)
  await page.select(select, '2')
  await preview(2)
  await page.$eval('form', form => { form.requestSubmit(); form.requestSubmit() })
  await finish(500)
  await page.waitForSelector('[role=alert]')
  assert.deepEqual(await page.evaluate(() => window.posts), [{ version:2, note:draft }])
  await page.evaluate(() => { window.failRefresh = true })
  await page.click(send)
  await finish(409)
  await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('load'))
  assert.ok(await page.$eval(send, b => b.disabled))
  await page.click('button[aria-label="Reload latest"]')
  await preview(3)
  // Advancing to v3 resets stagedPr confirmation cleanly
  assert.equal(await page.$('a[href="/inbox?d=dec-123"]'), null)
  assert.equal(await page.$eval('textarea', t => t.value), draft)
  assert.equal(await page.$eval('textarea', t => t.maxLength), 2000)
  await page.focus('textarea')
  await page.keyboard.down('Control')
  await page.keyboard.press('Enter')
  await page.keyboard.up('Control')
  await finish(200)
  await preview(4)
  assert.deepEqual(await page.evaluate(() => window.saved), [4])
  assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { version:3, note:draft })
  assert.equal(await page.$eval('textarea', t => t.value), '')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('dialog'))
  // A pinned read must stay pinned after failure, even when the server
  // responds with a different artifact or silently returns the latest.
  const before = await page.evaluate(() => {
    window.reads = []
    window.renderReview(1)
    return [window.posts, window.pushes, window.saved]
  })
  for (const failure of ["missing", "wrongVersion", "wrongId"]) {
    await page.evaluate(key => {
      window.wrongVersion = key === "wrongVersion"
      window.wrongId = key === "wrongId"
    },failure)
    await finish(failure === "missing" ? 404 : 200)
    await page.waitForSelector('[data-pinned-version="1"] [role=alert]')
    assert.equal(await page.$("dialog iframe,dialog form,dialog select"), null)
    await clickButtonByText('Retry')
  }
  await page.evaluate(()=>{window.wrongId = false})
  await finish(200)
  await preview(1)
  assert.deepEqual(await page.evaluate(()=>window.reads), Array(4).fill('/api/inbox/artifacts/sample?version=1'))
  for(const width of [890,1099,1100,1440]){
    await page.setViewport({width,height:width===890?620:900})
    assert.equal(await page.$('dialog textarea,dialog form,dialog select,dialog aside'),null)
    assert.match(await page.$eval("dialog",el=>el.innerText),/v1 · Read-only/)
    assert.ok(await page.$eval("dialog",el=>el.scrollWidth<=innerWidth))
    assert.equal(await page.$eval('iframe',el=>el.getAttribute('sandbox')),'allow-scripts')
  }
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>!document.querySelector('dialog'))
  assert.deepEqual(await page.evaluate(()=>[window.posts,window.pushes,window.saved]),before)
  console.log('PASS: pinned artifact, exact retry, mismatched ID and version rejection, zero writes')
  console.log('PASS: native modal, responsive preview, viewport switcher, GitHub PR staging, sandbox, history, cancellation, draft, duplicate submit, conflict recovery and save')
} finally {
  await browser.close()
}
