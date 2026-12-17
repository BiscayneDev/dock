// Run from Dock with esbuild on NODE_PATH and Chrome installed. All requests are synthetic.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import puppeteer from 'puppeteer-core'

const { build } = createRequire(import.meta.url)('esbuild')
const bundle = await build({
  bundle: true, write: false, jsx: 'automatic',
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { StrictMode } from 'react'
    import { createRoot } from 'react-dom/client'
    import { ArtifactReview } from './components/artifacts/ArtifactReview'
    const root = createRoot(document.querySelector('main'))
    window.saved = []
    window.posts = []
    window.pending = []
    let latest = 2
    window.fetch = async (url, init = {}) => {
      const [path, query] = url.split('?')
      if (path !== '/api/inbox/artifacts/sample') throw Error(path)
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
      const v = query ? version : latest
      return Response.json({ id:'sample', title:'Studio ' + 'longtitle'.repeat(18),
        version:v, html:'<h1>Draft '+v+'</h1>',
        history:Array.from({length:v}, (_,i)=>({version:i+1,note:'Direction '+(i+1)})) })
    }
    root.render(<StrictMode><ArtifactReview id="sample" onClose={()=>root.unmount()}
      onSaved={v=>saved.push(v)} /></StrictMode>)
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
  await preview(2)
  assert.equal(await page.$eval('iframe', el => el.getAttribute('sandbox')), 'allow-scripts')
  assert.match(await page.$eval('iframe', el => el.srcdoc), /img-src data:;/)
  for (const [width,height] of [[1440,900],[390,844],[360,720],[1024,768]]) {
    await page.setViewport({ width,height })
    assert.ok(await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect()
      const d = box('dialog'), f = box('iframe'), t = box('textarea')
      return d.width === innerWidth && d.height === innerHeight && f.height > innerHeight/2 &&
        document.querySelector('dialog').scrollWidth <= innerWidth && box('button[type=submit]').bottom <= innerHeight &&
        (innerWidth < 1024 ? t.top >= f.bottom : t.left >= f.right && f.width > innerWidth * .6)
    }), `layout ${width}`)
  }
  const select = 'select[aria-label="Version"]'
  const send = 'button[type=submit]'
  const draft = 'Make the headline shorter'
  assert.ok(await page.$eval(send, b => b.disabled))
  await page.type('textarea', draft)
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
  assert.equal(await page.$eval('textarea', t => t.value), draft)
  await page.click(send)
  await finish(200)
  await preview(4)
  assert.deepEqual(await page.evaluate(() => window.saved), [4])
  assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { version:3, note:draft })
  assert.equal(await page.$eval('textarea', t => t.value), '')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('dialog'))
  console.log('PASS: native modal, responsive preview, sandbox, history, cancellation, draft, duplicate submit, conflict recovery and save')
} finally {
  await browser.close()
}
