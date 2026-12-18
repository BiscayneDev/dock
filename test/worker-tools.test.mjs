import test from "node:test"
import assert from "node:assert/strict"
import {
  validatePublicFetchUrl,
  htmlToReadableText,
  parseDuckDuckGoHtml,
  summarizeToolCallLabel,
} from "../lib/worker-tools-pure.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"
import { EVENT } from "../lib/task-runs.ts"

// ── 1. validatePublicFetchUrl ──────────────────────────────────────────────────

test("validatePublicFetchUrl allows valid public https URLs", () => {
  const res = validatePublicFetchUrl("https://docs.moonpay.com/payments/checkout?lang=node")
  assert.deepEqual(res, {
    ok: true,
    url: "https://docs.moonpay.com/payments/checkout?lang=node",
  })

  // Public IPv4 edges just outside private ranges are permitted
  for (const publicIp of [
    "https://1.1.1.1/dns-query",
    "https://172.15.255.255/",
    "https://172.32.0.1/",
    "https://100.63.255.255/",
    "https://100.128.0.1/",
  ]) {
    assert.equal(validatePublicFetchUrl(publicIp).ok, true, publicIp)
  }
})

test("validatePublicFetchUrl rejects non-https, malformed URLs, and embedded credentials", () => {
  for (const bad of [
    "",
    "not a url",
    "http://example.com/path",
    "ftp://example.com/file",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@example.com/secret",
    "https://token@example.com/secret",
  ]) {
    const res = validatePublicFetchUrl(bad)
    assert.equal(res.ok, false, `expected ${bad} to be rejected`)
  }
})

test("validatePublicFetchUrl rejects localhost, internal/metadata hosts, IPv6, and private IPv4 ranges", () => {
  const blocked = [
    "https://localhost/api",
    "https://api.localhost/v1",
    "https://printer.local/",
    "https://db.internal/status",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://intranet/admin",
    "https://[::1]/",
    "https://[fe80::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://127.0.0.1:8080/",
    "https://127.99.1.2/",
    "https://10.0.0.1/",
    "https://10.255.255.254/",
    "https://0.0.0.0/",
    "https://169.254.169.254/latest/meta-data/",
    "https://192.168.0.1/",
    "https://192.168.255.10/",
    "https://172.16.0.1/",
    "https://172.24.10.5/",
    "https://172.31.255.254/",
    "https://100.64.0.1/",
    "https://100.100.100.100/",
    "https://100.127.255.254/",
  ]
  for (const url of blocked) {
    const res = validatePublicFetchUrl(url)
    assert.equal(res.ok, false, `expected SSRF block for ${url}`)
  }
})

// ── 2. htmlToReadableText ──────────────────────────────────────────────────────

test("htmlToReadableText strips scripts/styles/svg/comments and converts headings, lists, and entities", () => {
  const rawHtml = `
    <!doctype html>
    <html>
      <head>
        <style>body { color: red; }</style>
        <script>window.__SECRET__ = "ignore me";</script>
      </head>
      <body>
        <!-- hidden comment -->
        <svg viewBox="0 0 10 10"><text>icon</text></svg>
        <noscript>Enable JS</noscript>
        <article>
          <h1>Pricing &amp; Plans</h1>
          <p>Starter costs &quot;$29/mo&quot; &lt;billed monthly&gt; &amp;lt;safe&amp;gt;.</p>
          <ul>
            <li>Unlimited&nbsp;projects</li>
            <li>Team&#39;s SSO</li>
          </ul>
          <div>Line one<br/>Line two</div>
        </article>
      </body>
    </html>
  `
  const text = htmlToReadableText(rawHtml)
  assert.ok(!text.includes("__SECRET__"), "script content stripped")
  assert.ok(!text.includes("color: red"), "style content stripped")
  assert.ok(!text.includes("Enable JS"), "noscript stripped")
  assert.ok(!text.includes("hidden comment"), "comments stripped")
  assert.ok(!text.includes("icon"), "svg stripped")
  assert.match(text, /## Pricing & Plans/)
  assert.ok(text.includes('Starter costs "$29/mo" <billed monthly> &lt;safe&gt;.'))
  assert.ok(text.includes("- Unlimited projects"))
  assert.ok(text.includes("- Team's SSO"))
  assert.ok(text.includes("Line one\nLine two"))
})

test("htmlToReadableText enforces maxChars cleanly", () => {
  const longHtml = `<p>${"word ".repeat(500)}</p>`
  const capped = htmlToReadableText(longHtml, 120)
  assert.ok(capped.length <= 120)
  assert.ok(capped.length > 90)
})

// ── 3. parseDuckDuckGoHtml ─────────────────────────────────────────────────────

test("parseDuckDuckGoHtml unwraps uddg links, pairs snippets, filters unsafe URLs, and respects limit", () => {
  const sample = `
    <div class="results">
      <div class="result">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flinear.app%2Fpricing&amp;rut=12345">Linear <b>Pricing</b> &amp; Plans</a>
        </h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flinear.app%2Fpricing">Streamlined issue tracking for modern software teams.</a>
      </div>
      <div class="result">
        <h2 class="result__title">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data">Metadata Leak</a>
        </h2>
        <div class="result__snippet">Should be dropped by validatePublicFetchUrl.</div>
      </div>
      <div class="result">
        <h2 class="result__title">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2Fplain-http.example.com%2F">Insecure HTTP</a>
        </h2>
        <div class="result__snippet">Should also be dropped (https only).</div>
      </div>
      <div class="result">
        <a class="result-link" href="https://duckduckgo.com/l/?kh=-1&amp;uddg=https%3A%2F%2Fvercel.com%2Fdocs">Vercel Docs</a>
        <td class="result-snippet">Deploy frontend apps fast.</td>
      </div>
      <div class="result">
        <a class="result__a" href="https://supabase.com/docs/guides/auth">Supabase Auth</a>
        <span class="result__snippet">Open source Postgres authentication.</span>
      </div>
    </div>
  `

  const all = parseDuckDuckGoHtml(sample, 5)
  assert.equal(all.length, 3)
  assert.deepEqual(all[0], {
    title: "Linear Pricing & Plans",
    url: "https://linear.app/pricing",
    snippet: "Streamlined issue tracking for modern software teams.",
  })
  assert.deepEqual(all[1], {
    title: "Vercel Docs",
    url: "https://vercel.com/docs",
    snippet: "Deploy frontend apps fast.",
  })
  assert.deepEqual(all[2], {
    title: "Supabase Auth",
    url: "https://supabase.com/docs/guides/auth",
    snippet: "Open source Postgres authentication.",
  })

  const limited = parseDuckDuckGoHtml(sample, 2)
  assert.equal(limited.length, 2)
})

// ── 4. summarizeToolCallLabel ──────────────────────────────────────────────────

test("summarizeToolCallLabel formats all worker tools concisely within 100 chars", () => {
  assert.equal(
    summarizeToolCallLabel("web_search", { query: "B2B SaaS pricing benchmarks" }),
    "Searching web: B2B SaaS pricing benchmarks",
  )
  assert.equal(
    summarizeToolCallLabel("webfetch", { url: "https://docs.moonpay.com/billing/subscriptions?ref=1" }),
    "Reading docs.moonpay.com/billing/subscriptions",
  )
  assert.equal(
    summarizeToolCallLabel("memory", { query: "icp enterprise" }),
    "Recalling workspace knowledge: icp enterprise",
  )
  assert.equal(summarizeToolCallLabel("memory", {}), "Recalling workspace knowledge")
  assert.equal(
    summarizeToolCallLabel("flag_knowledge", { kind: "stale", ref: "domain/pricing" }),
    "Flagging knowledge (stale): domain/pricing",
  )
  assert.equal(
    summarizeToolCallLabel("write_deliverable", { title: "Competitor Matrix Q4" }),
    "Writing deliverable: Competitor Matrix Q4",
  )
  assert.equal(
    summarizeToolCallLabel("render_html_preview", { title: "landing-page" }),
    "Render HTML preview: landing-page",
  )
  assert.equal(summarizeToolCallLabel("render_html_preview", {}), "Render HTML preview")
  assert.equal(summarizeToolCallLabel("custom_probe", {}), "Running custom_probe")

  const huge = summarizeToolCallLabel("web_search", { query: "x".repeat(250) })
  assert.ok(huge.length <= 100, `expected <= 100 chars, got ${huge.length}`)
})

// ── 5. EVENT telemetry constants ───────────────────────────────────────────────

test("EVENT includes tool_call and deliverable event kinds", () => {
  assert.equal(EVENT.toolCall, "tool_call")
  assert.equal(EVENT.deliverable, "deliverable")
})

// ── 6. buildWorkerTools (mode gating, SSRF redirects, fallbacks, deliverables) ─

const fakeAdmin = /** @type {any} */ ({})

test("buildWorkerTools filters exposed tools by RunMode policy", () => {
  const exploreTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "explore",
  })
  assert.deepEqual(Object.keys(exploreTools), ["web_search"])

  const planTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "plan",
  })
  assert.deepEqual(Object.keys(planTools).sort(), ["memory", "web_search", "webfetch"])

  const buildTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "build",
  })
  assert.deepEqual(Object.keys(buildTools).sort(), [
    "flag_knowledge",
    "memory",
    "web_search",
    "webfetch",
    "write_deliverable",
  ])
})

test("webfetch blocks 302 redirects to private/metadata IPs and follows valid public redirects", async () => {
  const requestedUrls = []
  const mockFetch = async (input) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url === "https://public.example.com/evil-redirect") {
      return new Response("", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      })
    }
    if (url === "https://public.example.com/loopback-redirect") {
      return new Response("", {
        status: 302,
        headers: { location: "https://127.0.0.1/internal" },
      })
    }
    if (url === "https://public.example.com/start") {
      return new Response("", {
        status: 301,
        headers: { location: "/docs/final" },
      })
    }
    if (url === "https://public.example.com/docs/final") {
      return new Response("<html><body><h1>Guide</h1><p>Verified content.</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })
    }
    return new Response("not found", { status: 404 })
  }

  const tools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "build",
    fetchImpl: mockFetch,
  })

  const blockedMeta = await tools.webfetch.execute(
    { url: "https://public.example.com/evil-redirect" },
    /** @type {any} */ ({}),
  )
  assert.equal(blockedMeta.ok, false)
  assert.match(blockedMeta.error, /redirect_blocked/)
  assert.ok(!requestedUrls.some((u) => u.includes("169.254.169.254")))

  const blockedLoopback = await tools.webfetch.execute(
    { url: "https://public.example.com/loopback-redirect" },
    /** @type {any} */ ({}),
  )
  assert.equal(blockedLoopback.ok, false)
  assert.match(blockedLoopback.error, /redirect_blocked/)
  assert.ok(!requestedUrls.some((u) => u.includes("127.0.0.1")))

  const okRes = await tools.webfetch.execute(
    { url: "https://public.example.com/start" },
    /** @type {any} */ ({}),
  )
  assert.equal(okRes.ok, true)
  assert.equal(okRes.url, "https://public.example.com/docs/final")
  assert.match(okRes.content, /## Guide/)
  assert.match(okRes.content, /Verified content\./)
})

test("web_search returns fallback note instead of throwing when search endpoint errors", async () => {
  const tools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "explore",
    fetchImpl: async () => {
      throw new Error("ECONNRESET")
    },
  })

  const res = await tools.web_search.execute({ query: "latest market share" }, /** @type {any} */ ({}))
  assert.deepEqual(res.results, [])
  assert.match(res.note, /Search unavailable right now/)
})

test("memory ranks active workspace knowledge docs by keyword overlap and skips superseded", async () => {
  const fakeDocs = [
    {
      doc_id: "domain/icp",
      title: "Enterprise ICP",
      description: "Target buyer persona for enterprise security teams",
      type: "domain",
      status: "active",
      trust_tier: "human-reviewed",
      tags: ["enterprise", "sales"],
      body: "SOC2 and SAML are mandatory requirements.",
    },
    {
      doc_id: "domain/old-icp",
      title: "Legacy Enterprise ICP",
      description: "Old persona",
      type: "domain",
      status: "superseded",
      trust_tier: "unverified",
      tags: ["enterprise"],
      body: "Outdated.",
    },
    {
      doc_id: "skill/deploy",
      title: "Vercel Deploy Ops",
      description: "Deployment runbook",
      type: "skill",
      status: "active",
      trust_tier: "machine-confirmed",
      tags: ["ops"],
      body: "Run next build before promoting.",
    },
  ]

  const tools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-1",
    mode: "plan",
    knowledgeRepo: {
      listDocs: async () => /** @type {any} */ (fakeDocs),
    },
  })

  const out = await tools.memory.execute({ query: "enterprise SAML buyer" }, /** @type {any} */ ({}))
  assert.equal(out.matches.length, 1)
  assert.equal(out.matches[0].docId, "domain/icp")
  assert.equal(out.matches[0].trustTier, "human-reviewed")
})

test("flag_knowledge and write_deliverable persist structured artifacts in build mode", async () => {
  const recordedEvents = []
  const deliverables = []
  let flaggedInput = null

  const tools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-99",
    mode: "build",
    recordEvent: async (kind, data) => {
      recordedEvents.push({ kind, data })
    },
    onDeliverable: (d) => deliverables.push(d),
    callFlagKnowledge: async (_admin, input) => {
      flaggedInput = input
      return { ok: true, id: "flag-1", flagHash: "abc", duplicate: false }
    },
  })

  const flagRes = await tools.flag_knowledge.execute(
    { kind: "missing", ref: "domain/competitors", suggestedFix: "Add Acme Corp pricing" },
    /** @type {any} */ ({}),
  )
  assert.deepEqual(flagRes, { flagged: true })
  assert.equal(flaggedInput.runId, "run-99")

  const badDeliverable = await tools.write_deliverable.execute(
    { title: "", markdown: "body" },
    /** @type {any} */ ({}),
  )
  assert.equal(badDeliverable.saved, false)

  const goodDeliverable = await tools.write_deliverable.execute(
    { title: "Competitive Brief", markdown: "### Key Findings\n\n- Point A\n- Point B" },
    /** @type {any} */ ({}),
  )
  assert.deepEqual(goodDeliverable, { saved: true, title: "Competitive Brief" })
  assert.equal(deliverables.length, 1)
  assert.equal(recordedEvents.length, 1)
  assert.equal(recordedEvents[0].kind, EVENT.deliverable)
  assert.equal(recordedEvents[0].data.title, "Competitive Brief")
})

test("Chief worker run exposes stage_swarm_brief and inspect_workspace in build mode ($0.00 proposed invariant)", async () => {
  let stagedParams = null
  const chiefTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-chief",
    ownerId: "user-chief",
    runId: "run-chief",
    agentKey: "chief",
    mode: "build",
    inspectWorkspace: async () => ({ ok: true, pendingInboxApprovals: 2, recentBriefs: [] }),
    stageSwarmBrief: async (params) => {
      stagedParams = params
      return {
        briefId: "brief-123",
        goal: params.goal,
        budgetCents: params.budgetCents,
        specialists: ["scout", "builder", "deal-flow", "baron"],
      }
    },
  })
  assert.ok("inspect_workspace" in chiefTools)
  assert.ok("stage_swarm_brief" in chiefTools)

  const inspectRes = await chiefTools.inspect_workspace.execute({}, /** @type {any} */ ({}))
  assert.equal(inspectRes.pendingInboxApprovals, 2)

  const stageRes = await chiefTools.stage_swarm_brief.execute(
    { goal: "Research Solana USDC x402 channels from Dinghy iMessage", budgetCents: 40 },
    /** @type {any} */ ({}),
  )
  assert.equal(stageRes.ok, true)
  assert.equal(stageRes.state, "proposed")
  assert.equal(stageRes.spentCents, 0)
  assert.equal(stageRes.briefId, "brief-123")
  assert.equal(stagedParams.budgetCents, 40)
})

test("render_html_preview is gated by htmlPreviewEnabled and RunMode, validates HTML, and invokes onHtmlPreview", async () => {
  // Plan and explore modes filter out render_html_preview even when htmlPreviewEnabled: true
  for (const mode of /** @type {const} */ (["plan", "explore"])) {
    const gatedTools = buildWorkerTools({
      admin: fakeAdmin,
      workspaceId: "ws-1",
      ownerId: "user-1",
      runId: "run-1",
      mode,
      htmlPreviewEnabled: true,
    })
    assert.equal("render_html_preview" in gatedTools, false, `must not expose render_html_preview in ${mode}`)
  }

  const previews = []
  const events = []
  const buildPreviewTools = buildWorkerTools({
    admin: fakeAdmin,
    workspaceId: "ws-1",
    ownerId: "user-1",
    runId: "run-html",
    mode: "build",
    htmlPreviewEnabled: true,
    recordEvent: async (kind, data) => {
      events.push({ kind, data })
    },
    onHtmlPreview: (p) => {
      previews.push(p)
    },
  })

  assert.ok("render_html_preview" in buildPreviewTools)

  // Valid HTML succeeds and calls onHtmlPreview + recordEvent
  const validHtml = "<!doctype html><html><body><main><h1>Shipyard Launchpad</h1><p>Verified pricing</p></main></body></html>"
  const okRes = await buildPreviewTools.render_html_preview.execute(
    { title: 'Launchpad "v1"', html: validHtml },
    /** @type {any} */ ({}),
  )
  assert.equal(okRes.ok, true)
  assert.equal(okRes.title, 'Launchpad "v1"')
  assert.equal(okRes.byteLength, Buffer.byteLength(validHtml, "utf8"))
  assert.match(okRes.instruction, /```html title="Launchpad 'v1'"/)
  assert.deepEqual(previews, [{ title: 'Launchpad "v1"', html: validHtml }])
  assert.deepEqual(events, [
    { kind: "html_preview", data: { title: 'Launchpad "v1"', byteLength: Buffer.byteLength(validHtml, "utf8") } },
  ])

  // Embedded triple backticks fail cleanly
  const fencedHtml = "<!doctype html><html><body><pre>```js\nconsole.log(1)\n```</pre></body></html>"
  const backtickRes = await buildPreviewTools.render_html_preview.execute(
    { title: "Bad Fences", html: fencedHtml },
    /** @type {any} */ ({}),
  )
  assert.deepEqual(backtickRes, {
    ok: false,
    error: "HTML preview must not contain markdown code fences.",
  })
  assert.equal(previews.length, 1)

  // Oversized HTML (> 96 KB) fails cleanly
  const hugeHtml = `<!doctype html><html><body><div>${"x".repeat(97 * 1024)}</div></body></html>`
  const hugeRes = await buildPreviewTools.render_html_preview.execute(
    { title: "Too Large", html: hugeHtml },
    /** @type {any} */ ({}),
  )
  assert.equal(hugeRes.ok, false)
  assert.match(hugeRes.error, /exceeds the 96 KB limit/)
  assert.equal(previews.length, 1)
})
