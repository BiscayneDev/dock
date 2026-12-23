import test from "node:test"
import assert from "node:assert/strict"
import { toInboxItems } from "../lib/inbox-query.ts"
import { inboxBuild, inboxPreviewDocument } from "../lib/inbox-build.ts"
import { INLINE_PREVIEW_SANDBOX } from "../lib/html-preview-pure.ts"

const id = "6e08ec64-5a14-40a2-8e3f-d4bf76445ebc"
const parentRunId = "4fb9ea6f-0834-4fde-a675-9dae53d137b8"
const prompt = "Keep Studio Estimate exactly as it is and add a live Deposit (25%) below Total in USD."
const output = '<!doctype html><html><head><title>Studio Estimate</title></head><body><button>Calculate</button><script>calculate()</script></body></html>'
const payload = { prompt, tinker: { version: 1, chief: "chief", parentRunId } }
function run(overrides = {}) {
  return toInboxItems({runs: [{ id, status: "succeeded", agent_key: "builder", payload, output, ...overrides }]})[0]
}

test("a completed revision carries its title, request, previous version and direct canvas link", () => {
  assert.deepEqual(inboxBuild(run()), {
    title: "Studio Estimate", request: prompt, parentRunId, href: "/tinker/open?build=" + id, html: output,
  })
})

test("standalone HTML gets a preview without inventing a canvas link or leaking source into the request", () => {
  const build = inboxBuild(run({payload: {prompt: "Improve this\n" + output}, output: "```html\n" + output + "\n```"}))
  assert.equal(build.request, "Improve this")
  assert.equal(build.html, output)
  assert.equal(build.href, null)
})

test("a partial or oversized result stays hidden, regular messages and errors stay readable", () => {
  assert.equal(inboxBuild(run({output: "<!doctype html><body>"})).html, null)
  assert.equal(inboxBuild(run({output: output.replace("Calculate", "x".repeat(100000))})).html, null)
  assert.equal(inboxBuild(run({payload: {}, output: "Report ready"})), null)
  assert.equal(inboxBuild(run({status:"failed", error:"Timeout"})), null)
  assert.equal(inboxBuild({...run(), type:"message"}), null)
})

test("the sandbox permits only scripts and installs the preview policy before generated markup", () => {
  assert.equal(INLINE_PREVIEW_SANDBOX, "allow-scripts")
  const doc = inboxPreviewDocument(output)
  assert.ok(doc.endsWith(output))
  const prefix = doc.slice(0, -output.length)
  assert.match(prefix, /Content-Security-Policy/)
  for (const directive of ["default-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(prefix.includes(directive))
  assert.doesNotMatch(prefix, /https?:/)
})
