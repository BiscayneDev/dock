// Pure landing-sync helpers: binding validation, memory serialization, deterministic IDs,
// TSX/HTML PR file generation, and bounded 2-wave audit/design prompts.
// Run: node --test test/landing-sync.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import ts from "typescript"
import { validateBranchName } from "../lib/github-proposals.ts"
import {
  ALLOWED_LANDING_EXTENSIONS,
  DEFAULT_LANDING_TARGET_PATH,
  LANDING_MEMORY_PREFIX,
  artifactPushRunId,
  buildLandingArtifactPrFiles,
  buildLandingSyncBranchName,
  composeLandingAuditWavePrompt,
  composeLandingDesignWavePrompt,
  escapeJsStringLiteral,
  parseLandingBindingFromMemory,
  resolveLandingDesignerKey,
  serializeLandingBindingToMemory,
  validateLandingBinding,
  validateLandingTargetPath,
} from "../lib/landing-sync.ts"

test("constants match specification", () => {
  assert.equal(DEFAULT_LANDING_TARGET_PATH, "public/landing.html")
  assert.deepEqual(ALLOWED_LANDING_EXTENSIONS, [".html", ".htm", ".tsx"])
  assert.equal(LANDING_MEMORY_PREFIX, "[landing:v1] ")
})

test("validateLandingTargetPath: defaults blank/null/undefined and enforces allowed extensions & safe repo paths", () => {
  assert.deepEqual(validateLandingTargetPath(undefined), { ok: true, path: "public/landing.html" })
  assert.deepEqual(validateLandingTargetPath(null), { ok: true, path: "public/landing.html" })
  assert.deepEqual(validateLandingTargetPath(""), { ok: true, path: "public/landing.html" })
  assert.deepEqual(validateLandingTargetPath("   "), { ok: true, path: "public/landing.html" })

  assert.deepEqual(validateLandingTargetPath("index.htm"), { ok: true, path: "index.htm" })
  assert.deepEqual(validateLandingTargetPath("./app/landing/page.tsx"), { ok: true, path: "app/landing/page.tsx" })
  assert.deepEqual(validateLandingTargetPath("docs/Marketing.HTML"), { ok: true, path: "docs/Marketing.HTML" })

  const badExt = validateLandingTargetPath("app/page.ts")
  assert.equal(badExt.ok, false)
  assert.equal(badExt.error, "targetPath must end with .html, .htm, or .tsx")

  const traversal = validateLandingTargetPath("../secret.html")
  assert.equal(traversal.ok, false)

  const abs = validateLandingTargetPath("/etc/passwd.html")
  assert.equal(abs.ok, false)

  const nonStr = validateLandingTargetPath(42)
  assert.equal(nonStr.ok, false)
})

test("validateLandingBinding: validates repos, defaults landingRepo and targetPath, and enforces public https liveUrl", () => {
  const minimal = validateLandingBinding({ productRepo: "https://github.com/AcmeCorp/dock-app.git" })
  assert.equal(minimal.ok, true)
  if (minimal.ok) {
    assert.deepEqual(minimal.value, {
      productRepo: "AcmeCorp/dock-app",
      landingRepo: "AcmeCorp/dock-app",
      targetPath: "public/landing.html",
      liveUrl: null,
    })
  }

  const full = validateLandingBinding({
    productRepo: "AcmeCorp/core-api",
    landingRepo: "AcmeCorp/marketing-site",
    targetPath: "app/page.tsx",
    liveUrl: "https://acme.example.com/product",
  })
  assert.equal(full.ok, true)
  if (full.ok) {
    assert.deepEqual(full.value, {
      productRepo: "AcmeCorp/core-api",
      landingRepo: "AcmeCorp/marketing-site",
      targetPath: "app/page.tsx",
      liveUrl: "https://acme.example.com/product",
    })
  }

  const blankOptional = validateLandingBinding({
    productRepo: "AcmeCorp/core-api",
    landingRepo: "   ",
    targetPath: " ",
    liveUrl: "",
  })
  assert.equal(blankOptional.ok, true)
  if (blankOptional.ok) {
    assert.equal(blankOptional.value.landingRepo, "AcmeCorp/core-api")
    assert.equal(blankOptional.value.targetPath, "public/landing.html")
    assert.equal(blankOptional.value.liveUrl, null)
  }

  for (const bad of [
    null,
    undefined,
    [],
    "str",
    { productRepo: "not-a-slug" },
    { productRepo: "Acme/app", landingRepo: "bad slug" },
    { productRepo: "Acme/app", targetPath: "README.md" },
    { productRepo: "Acme/app", liveUrl: 123 },
    { productRepo: "Acme/app", liveUrl: "http://acme.example.com" },
    { productRepo: "Acme/app", liveUrl: "https://localhost:3000" },
    { productRepo: "Acme/app", liveUrl: "https://127.0.0.1/landing" },
    { productRepo: "Acme/app", liveUrl: "https://169.254.169.254/latest/meta-data" },
  ]) {
    const res = validateLandingBinding(bad)
    assert.equal(res.ok, false, `expected failure for ${JSON.stringify(bad)}`)
  }
})

test("serializeLandingBindingToMemory & parseLandingBindingFromMemory round-trip and skip malformed entries", () => {
  const binding = {
    productRepo: "BiscayneDev/dock",
    landingRepo: "BiscayneDev/dock-web",
    targetPath: "app/landing/page.tsx",
    liveUrl: "https://dock.example.com/",
  }
  const encoded = serializeLandingBindingToMemory(binding)
  assert.ok(encoded.startsWith(LANDING_MEMORY_PREFIX))

  const parsed = parseLandingBindingFromMemory([
    { content: "unrelated workspace note" },
    { content: `${LANDING_MEMORY_PREFIX}{broken json` },
    { content: `${LANDING_MEMORY_PREFIX}${JSON.stringify({ productRepo: "bad" })}` },
    { content: encoded },
    {
      content: serializeLandingBindingToMemory({
        productRepo: "Other/repo",
        landingRepo: "Other/repo",
        targetPath: "public/landing.html",
        liveUrl: null,
      }),
    },
  ])
  assert.deepEqual(parsed, binding)
  assert.equal(parseLandingBindingFromMemory([{ content: "nothing" }, {}]), null)
})

test("resolveLandingDesignerKey: respects priority designer > frontend > deal-flow and ignores chiefs/invalid keys", () => {
  assert.equal(resolveLandingDesignerKey(), "deal-flow")
  assert.equal(resolveLandingDesignerKey([]), "deal-flow")
  assert.equal(
    resolveLandingDesignerKey([
      { key: "designer", isChief: true },
      { key: "frontend", isChief: false },
      { key: "deal-flow", isChief: false },
    ]),
    "frontend",
  )
  assert.equal(
    resolveLandingDesignerKey([
      { key: "deal-flow" },
      { key: "designer" },
      { key: "frontend" },
    ]),
    "designer",
  )
  assert.equal(
    resolveLandingDesignerKey([
      { key: "bad key!" },
      { key: "scout" },
    ]),
    "deal-flow",
  )
})

test("buildLandingSyncBranchName: deterministic, handles invalid version numbers, and passes validateBranchName", () => {
  const b1 = buildLandingSyncBranchName(3, "<!doctype html><html><body>v3</body></html>")
  assert.match(b1, /^dock\/landing-sync-v3-[0-9a-f]{8}$/)
  assert.deepEqual(validateBranchName(b1), { ok: true, branchName: b1 })

  const bFallbackZero = buildLandingSyncBranchName(0, "html")
  const bFallbackNeg = buildLandingSyncBranchName(-4, "html")
  const bFallbackFloat = buildLandingSyncBranchName(1.5, "html")
  assert.match(bFallbackZero, /^dock\/landing-sync-v1-[0-9a-f]{8}$/)
  assert.equal(bFallbackZero, bFallbackNeg)
  assert.equal(bFallbackZero, bFallbackFloat)
  assert.equal(validateBranchName(bFallbackZero).ok, true)
})

test("artifactPushRunId: deterministic UUID v4 shape normalized on artifactId", () => {
  const id1 = artifactPushRunId("  Artifact-ABC  ", 2)
  const id2 = artifactPushRunId("artifact-abc", 2)
  const id3 = artifactPushRunId("artifact-abc", 3)
  assert.equal(id1, id2)
  assert.notEqual(id1, id3)
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
})

test("buildLandingArtifactPrFiles: returns raw HTML for .html/.htm and compiles cleanly with TypeScript for hostile .tsx inputs", () => {
  const hostileHtml = [
    "<!doctype html><html><head><script>const x = `template ${injection}`;</script></head>",
    "<body>Line sep:\u2028Para sep:\u2029End</body></html>",
  ].join("\n")
  const hostileTitle = "Launch `v0.4` ${injection} </script>\u2028\u2029"

  const escaped = escapeJsStringLiteral(hostileTitle)
  assert.ok(!escaped.includes("</script>"))
  assert.ok(!escaped.includes("\u2028"))
  assert.ok(!escaped.includes("\u2029"))

  const htmlFiles = buildLandingArtifactPrFiles({
    targetPath: "public/landing.html",
    html: hostileHtml,
    title: hostileTitle,
  })
  assert.deepEqual(htmlFiles, [{ path: "public/landing.html", content: hostileHtml }])

  const htmFiles = buildLandingArtifactPrFiles({
    targetPath: "public/index.htm",
    html: hostileHtml,
    title: hostileTitle,
  })
  assert.deepEqual(htmFiles, [{ path: "public/index.htm", content: hostileHtml }])

  const tsxFiles = buildLandingArtifactPrFiles({
    targetPath: "app/landing/page.tsx",
    html: hostileHtml,
    title: hostileTitle,
  })
  assert.equal(tsxFiles.length, 1)
  assert.equal(tsxFiles[0].path, "app/landing/page.tsx")
  const tsx = tsxFiles[0].content
  assert.match(tsx, /export default function LandingPage\(\)/)
  assert.match(tsx, /srcDoc=\{LANDING_HTML\}/)

  const transpiled = ts.transpileModule(tsx, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      target: ts.ScriptTarget.ES2022,
    },
    reportDiagnostics: true,
  })
  assert.deepEqual(transpiled.diagnostics, [])
  assert.equal(transpiled.diagnostics?.length ?? 0, 0)

  assert.throws(() =>
    buildLandingArtifactPrFiles({
      targetPath: "src/index.ts",
      html: "<p>bad</p>",
      title: "Bad",
    }),
  )
})

test("composeLandingAuditWavePrompt & composeLandingDesignWavePrompt: bounded <=1500 chars, grounded, zero banned terms", () => {
  const binding = {
    productRepo: "BiscayneDev/dock",
    landingRepo: "BiscayneDev/dock-site",
    targetPath: "app/page.tsx",
    liveUrl: "https://dock.example.com/",
  }
  const auditPrompt = composeLandingAuditWavePrompt({
    goal: "Update the landing page for v0.4 release",
    binding,
    story: "Shipped x402 seller endpoints and deterministic inbox approvals.",
  })
  const designPrompt = composeLandingDesignWavePrompt({
    goal: "Update the landing page for v0.4 release",
    binding,
    customer: "Technical founders running lean AI teams",
    pricing: "$29/mo USDC starter tier",
  })

  assert.ok(auditPrompt.length > 100 && auditPrompt.length <= 1500, `audit len=${auditPrompt.length}`)
  assert.ok(designPrompt.length > 100 && designPrompt.length <= 1500, `design len=${designPrompt.length}`)

  assert.match(auditPrompt, /BiscayneDev\/dock/)
  assert.match(auditPrompt, /BiscayneDev\/dock-site/)
  assert.match(auditPrompt, /app\/page\.tsx/)
  assert.match(auditPrompt, /https:\/\/dock\.example\.com\//)
  assert.match(auditPrompt, /github_list_files/)
  assert.match(auditPrompt, /github_read_file/)
  assert.match(auditPrompt, /webfetch/)
  assert.match(auditPrompt, /Release Capability & Drift Spec/)

  assert.match(designPrompt, /Release Capability & Drift Spec/)
  assert.match(designPrompt, /<!doctype html>/i)
  assert.match(designPrompt, /96 KB/)
  assert.match(designPrompt, /1440px/)
  assert.match(designPrompt, /390px/)
  assert.match(designPrompt, /render_html_preview/)
  assert.match(designPrompt, /```html title="/)

  // Worst-case length bounds + no binding fallback
  const huge = "x".repeat(2000)
  const auditMax = composeLandingAuditWavePrompt({ goal: huge, binding: null, story: huge })
  const designMax = composeLandingDesignWavePrompt({ goal: huge, binding: null, customer: huge, pricing: huge })
  assert.ok(auditMax.length <= 1500)
  assert.ok(designMax.length <= 1500)

  const bannedFiat = new RegExp("\\b" + "str" + "ipe" + "\\b", "i")
  const bannedName = new RegExp("\\b" + "v" + "ic" + "\\b", "i")
  for (const p of [auditPrompt, designPrompt, auditMax, designMax]) {
    assert.doesNotMatch(p, bannedFiat)
    assert.doesNotMatch(p, bannedName)
  }
})
