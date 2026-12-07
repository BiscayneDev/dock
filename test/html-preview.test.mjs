import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildSandboxedPreviewSrcDoc,
  extractHtmlPreviewsFromMarkdown,
  INLINE_PREVIEW_CSP,
  INLINE_PREVIEW_SANDBOX,
  validateHtmlPreviewPayload,
} from "../lib/html-preview-pure.ts"

test("INLINE_PREVIEW_SANDBOX enforces opaque origin (strictly omits allow-same-origin)", () => {
  assert.equal(INLINE_PREVIEW_SANDBOX, "allow-scripts")
  assert.equal(INLINE_PREVIEW_SANDBOX.includes("allow-same-origin"), false)
  assert.ok(INLINE_PREVIEW_CSP.includes("default-src 'none'"))
})

test("extractHtmlPreviewsFromMarkdown extracts ```html preview blocks and Dinghy /p/<token> links", () => {
  const md = [
    "Here is the pricing card mockup:",
    "",
    '```html preview title="USDC Tier Card"',
    "<section><h1>Pro Plan</h1><p>$29 USDC / mo</p></section>",
    "```",
    "",
    "And the shared Dinghy page: https://www.getdinghy.sh/p/trip_miami_2026",
  ].join("\n")

  const { cleanedMarkdown, previews } = extractHtmlPreviewsFromMarkdown(md)
  assert.equal(previews.length, 2)
  assert.equal(previews[0].title, "USDC Tier Card")
  assert.ok(previews[0].html.includes("Pro Plan"))
  assert.equal(previews[1].dinghyPageUrl, "https://www.getdinghy.sh/p/trip_miami_2026")
  assert.equal(cleanedMarkdown.includes("```html preview"), false)
})

test("buildSandboxedPreviewSrcDoc injects strict CSP meta and postMessage resize observer", () => {
  const srcDoc = buildSandboxedPreviewSrcDoc("<div>Hello Preview</div>", "prev-42")
  assert.ok(srcDoc.includes('http-equiv="Content-Security-Policy"'))
  assert.ok(srcDoc.includes("default-src 'none'"))
  assert.ok(srcDoc.includes("dock-preview-height"))
  assert.ok(srcDoc.includes("prev-42"))

  const valid = validateHtmlPreviewPayload({ title: "Demo", html: "<p>ok</p>" })
  assert.equal(valid.ok, true)
  assert.equal(validateHtmlPreviewPayload({ html: "   " }).ok, false)
})
