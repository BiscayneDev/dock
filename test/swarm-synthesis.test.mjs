// Pure unit suite for WS1 Chief LLM synthesis + OKF knowledge roundtrip.
// Run: node --test test/swarm-synthesis.test.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import {
  ACTION_LABEL_MAX,
  ACTION_RATIONALE_MAX,
  HEADLINE_FALLBACK_MAX,
  HEADLINE_MAX,
  KNOWLEDGE_DOC_ID_MAX,
  buildChiefSynthesisPrompt,
  buildFallbackSynthesisEnvelope,
  buildSwarmKnowledgeDocSpec,
  formatSummaryFromEnvelope,
  parseChiefSynthesisJson,
  readStoredSynthesisEnvelope,
  slugifyKnowledgeDocId,
} from "../lib/swarm-synthesis.ts"
import { buildDocFields, documentView } from "../lib/knowledge-store.ts"
import { computeTrustTier, parseKnowledgeDocument } from "../lib/knowledge-schema.ts"

const BANNED_FIAT_RE = new RegExp("\\bstr" + "ipe\\b", "i")
const BANNED_CHIEF_NAME_RE = new RegExp("\\bvi" + "c\\b", "i")
const FIXED_NOW = "2026-11-28T15:00:00.000Z"

function sampleFallbackInput(overrides = {}) {
  return {
    briefId: "11111111-2222-3333-4444-555555555555",
    goal: "Instant USDC paylinks and x402 API metering for solo AI toolmakers",
    context: "Stage: pre-launch. Payment rail: MoonPay Commerce and Solana x402.",
    runs: [
      {
        agentKey: "scout",
        agentName: "Researcher",
        status: "succeeded",
        output:
          "# Competitor Landscape\n\nExisting API gateways require enterprise contracts and lack instant Solana USDC x402 settlement for solo builders.",
        urls: ["https://moonpay.com/commerce", "https://solana.com/developers"],
      },
      {
        agentKey: "builder",
        agentName: "Builder",
        status: "succeeded",
        output:
          "# MVP Architecture\n\nShip an edge middleware proxy verifying Solana USDC x402 headers first and Base USDC second, backed by MoonPay Commerce paylinks.",
        urls: ["https://base.org/docs"],
      },
      {
        agentKey: "deal-flow",
        agentName: "Growth",
        status: "succeeded",
        output:
          "# First 10 Customers\n\nTarget open-source MCP server authors shipping metered inference endpoints with a 5-minute drop-in SDK.",
      },
      {
        agentKey: "baron",
        agentName: "Operations",
        status: "succeeded",
        output:
          "# Unit Economics\n\nPrice starter tier at $29 USDC/mo plus 0.5% metered volume; gross margin stays above 82% at 50 active builders.",
      },
    ],
    ...overrides,
  }
}

test("slugifyKnowledgeDocId: produces canonical <=60-char lowercase domain/swarm-* slugs and safe fallback", () => {
  const id = slugifyKnowledgeDocId(
    "Instant USDC Paylinks & x402 API Metering for Solo AI Toolmakers (2026 Edition)!!!",
  )
  assert.ok(id.startsWith("domain/swarm-"))
  assert.ok(id.length <= KNOWLEDGE_DOC_ID_MAX, `expected <= 60 chars, got ${id.length}: ${id}`)
  assert.match(id, /^domain\/swarm-[a-z0-9-]+$/)
  assert.doesNotMatch(id, /--/)
  assert.doesNotMatch(id, /-$/)

  assert.equal(slugifyKnowledgeDocId(""), "domain/swarm-brief")
  assert.equal(slugifyKnowledgeDocId("   ???   "), "domain/swarm-brief")

  const bannedWord = "Str" + "ipe"
  const scrubbedSlug = slugifyKnowledgeDocId(`Migrate ${bannedWord} Billing to x402`)
  assert.doesNotMatch(scrubbedSlug, BANNED_FIAT_RE)
  assert.match(scrubbedSlug, /usdc/)
})

test("buildFallbackSynthesisEnvelope: deterministic envelope has <=260 headline, 4 bullets, and all 3 nextActions", () => {
  const input = sampleFallbackInput()
  const env = buildFallbackSynthesisEnvelope(input, FIXED_NOW)

  assert.equal(env.synthesizedBy, "deterministic")
  assert.equal(env.createdAt, FIXED_NOW)
  assert.ok(env.headline.length > 10 && env.headline.length <= HEADLINE_FALLBACK_MAX)
  assert.equal(env.bullets.length, 4)
  assert.deepEqual(
    env.bullets.map((b) => b.role),
    ["Researcher", "Builder", "Growth", "Operations"],
  )

  assert.equal(env.nextActions.length, 3)
  assert.deepEqual(
    env.nextActions.map((a) => ({ id: a.id, kind: a.kind })),
    [
      { id: "act-knowledge", kind: "save_knowledge" },
      { id: "act-followup", kind: "stage_followup_swarm" },
      { id: "act-chief", kind: "ask_chief" },
    ],
  )

  const [saveAct, followAct, chiefAct] = env.nextActions
  assert.equal(saveAct.label, "Save brief to Knowledge")
  assert.ok(saveAct.payload.docId?.startsWith("domain/swarm-"))
  assert.ok((saveAct.payload.description ?? "").length > 0)
  assert.deepEqual(saveAct.payload.tags, ["swarm", "research"])

  assert.equal(followAct.label, "Stage validation swarm")
  assert.equal(followAct.payload.budgetCents, 40)
  assert.ok((followAct.payload.goal ?? "").length > 10)

  assert.equal(chiefAct.label, "Turn into execution plan with Chief")
  assert.ok((chiefAct.payload.prompt ?? "").length > 10)
})

test("buildChiefSynthesisPrompt: enforces USDC / MoonPay Commerce / Solana+Base x402 guardrails with zero banned names", () => {
  const { system, prompt } = buildChiefSynthesisPrompt(sampleFallbackInput())

  assert.match(system, /USDC/)
  assert.match(system, /MoonPay Commerce/)
  assert.match(system, /Solana USDC/)
  assert.match(system, /Base USDC/)
  assert.match(system, /x402/)
  assert.match(system, /"save_knowledge"/)
  assert.match(system, /"stage_followup_swarm"/)
  assert.match(system, /"ask_chief"/)

  assert.doesNotMatch(system, BANNED_FIAT_RE)
  assert.doesNotMatch(prompt, BANNED_FIAT_RE)
  assert.doesNotMatch(system, BANNED_CHIEF_NAME_RE)
  assert.doesNotMatch(prompt, BANNED_CHIEF_NAME_RE)
  assert.match(prompt, /https:\/\/moonpay\.com\/commerce/)
})

test("parseChiefSynthesisJson: parses valid raw JSON and fenced JSON with prose wrapper", () => {
  const fallbackInput = sampleFallbackInput()
  const validPayload = {
    headline:
      "Launch the 5-minute x402 middleware for MCP authors at $29 USDC/mo; Solana USDC settlement keeps gross margin at 82%.",
    bullets: [
      { role: "Researcher", takeaway: "Zero live gateways bundle Solana x402 + MoonPay Commerce for solo devs." },
      { role: "Builder", takeaway: "Edge verifier ships in 48 hours on Solana USDC first, Base USDC second." },
      { role: "Growth", takeaway: "Seed 10 MCP authors via GitHub starter templates." },
      { role: "Operations", takeaway: "$29 USDC base + 0.5% fee clears break-even at 14 customers." },
    ],
    nextActions: [
      {
        kind: "save_knowledge",
        label: "Save x402 pricing verdict",
        rationale: "Keep competitor matrix and margin math in workspace recall.",
        payload: {
          docId: "domain/swarm-x402-mcp-pricing",
          title: "x402 MCP Pricing Synthesis",
          description: "Executive verdict on $29 USDC/mo x402 gateway launch.",
          tags: ["swarm", "x402", "pricing"],
        },
      },
      {
        kind: "stage_followup_swarm",
        label: "Validate MCP author conversion",
        rationale: "Test benchmark willingness-to-pay across top 20 MCP repos.",
        payload: {
          goal: "Benchmark top 20 MCP server repos for $29 USDC/mo x402 adoption friction",
          budgetCents: 60,
        },
      },
      {
        kind: "ask_chief",
        label: "Draft 48h build plan with Chief",
        rationale: "Break the Solana x402 middleware spec into concrete tasks.",
        payload: {
          prompt: "Draft the 48-hour engineering checklist for the Solana USDC x402 proxy.",
        },
      },
    ],
  }

  const direct = parseChiefSynthesisJson(JSON.stringify(validPayload), fallbackInput, {
    synthesizedBy: "shipyard/auto",
    nowIso: FIXED_NOW,
  })
  assert.equal(direct.synthesizedBy, "shipyard/auto")
  assert.equal(direct.createdAt, FIXED_NOW)
  assert.equal(direct.headline, validPayload.headline)
  assert.equal(direct.bullets.length, 4)
  assert.deepEqual(
    direct.nextActions.map((a) => a.id),
    ["act-knowledge", "act-followup", "act-chief"],
  )
  assert.equal(direct.nextActions[0].payload.docId, "domain/swarm-x402-mcp-pricing")
  assert.equal(direct.nextActions[1].payload.budgetCents, 60)

  const fenced = `Here is the cross-checked executive synthesis:\n\`\`\`json\n${JSON.stringify(validPayload, null, 2)}\n\`\`\`\nReady for execution.`
  const fromFenced = parseChiefSynthesisJson(fenced, fallbackInput, {
    synthesizedBy: "anthropic/claude-sonnet-4-5",
    nowIso: FIXED_NOW,
  })
  assert.equal(fromFenced.headline, validPayload.headline)
  assert.equal(fromFenced.synthesizedBy, "anthropic/claude-sonnet-4-5")
  assert.equal(fromFenced.nextActions[2].label, "Draft 48h build plan with Chief")
})

test("parseChiefSynthesisJson: malformed JSON safely returns deterministic fallback without throwing", () => {
  const fallbackInput = sampleFallbackInput()
  for (const broken of ["", "   ", "not json at all", '{"headline": "unterminated', "[]", "null"]) {
    const res = parseChiefSynthesisJson(broken, fallbackInput, {
      synthesizedBy: "shipyard/auto",
      nowIso: FIXED_NOW,
    })
    assert.equal(res.synthesizedBy, "deterministic")
    assert.equal(res.nextActions.length, 3)
    assert.deepEqual(
      res.nextActions.map((a) => a.kind),
      ["save_knowledge", "stage_followup_swarm", "ask_chief"],
    )
  }
})

test("parseChiefSynthesisJson: backfills missing nextActions, clamps lengths, and scrubs banned payment processor", () => {
  const fallbackInput = sampleFallbackInput()
  const banned = "Str" + "ipe"
  const raw = JSON.stringify({
    headline: `Use ${banned} Checkout immediately. ` + "Very long verdict detail ".repeat(20),
    bullets: [
      {
        role: "Builder",
        takeaway: `Replace ${banned} Connect webhooks with MoonPay Commerce USDC paylinks.`,
      },
    ],
    // Deliberately omit save_knowledge and ask_chief, and supply out-of-range fields on stage_followup_swarm
    nextActions: [
      {
        kind: "stage_followup_swarm",
        label: `Audit ${banned} migration `.repeat(6),
        rationale: `Compare ${banned} fees against Solana x402 `.repeat(8),
        payload: {
          goal: `Audit ${banned} replacement with x402`,
          budgetCents: 5,
        },
      },
    ],
  })

  const parsed = parseChiefSynthesisJson(raw, fallbackInput, {
    synthesizedBy: "shipyard/auto",
    nowIso: FIXED_NOW,
  })

  assert.ok(parsed.headline.length <= HEADLINE_MAX)
  assert.doesNotMatch(parsed.headline, BANNED_FIAT_RE)
  assert.doesNotMatch(parsed.bullets[0].takeaway, BANNED_FIAT_RE)

  assert.equal(parsed.nextActions.length, 3)
  assert.deepEqual(
    parsed.nextActions.map((a) => a.kind),
    ["save_knowledge", "stage_followup_swarm", "ask_chief"],
  )

  const [saveAct, followAct, chiefAct] = parsed.nextActions
  assert.equal(saveAct.id, "act-knowledge")
  assert.equal(saveAct.label, "Save brief to Knowledge")
  assert.ok(saveAct.payload.description && saveAct.payload.description.length > 0)
  assert.doesNotMatch(saveAct.payload.description ?? "", BANNED_FIAT_RE)

  assert.equal(followAct.id, "act-followup")
  assert.ok(followAct.label.length <= ACTION_LABEL_MAX)
  assert.ok(followAct.rationale.length <= ACTION_RATIONALE_MAX)
  assert.equal(followAct.payload.budgetCents, 40) // clamped from 5 up to minimum 40
  assert.doesNotMatch(followAct.label, BANNED_FIAT_RE)
  assert.doesNotMatch(followAct.rationale, BANNED_FIAT_RE)
  assert.doesNotMatch(followAct.payload.goal ?? "", BANNED_FIAT_RE)

  assert.equal(chiefAct.id, "act-chief")
  assert.equal(chiefAct.label, "Turn into execution plan with Chief")
})

test("formatSummaryFromEnvelope + readStoredSynthesisEnvelope: respects <=2000 char ceiling and roundtrips", () => {
  const input = sampleFallbackInput()
  const hugeBullets = Array.from({ length: 4 }, (_, idx) => ({
    role: `Role-${idx + 1}`,
    takeaway: `Detailed metric finding ${idx + 1} `.repeat(40),
  }))
  const parsed = parseChiefSynthesisJson(
    JSON.stringify({
      headline: "Decisive executive headline ".repeat(15),
      bullets: hugeBullets,
      nextActions: [],
    }),
    input,
    { synthesizedBy: "shipyard/auto", nowIso: FIXED_NOW },
  )

  const summary = formatSummaryFromEnvelope(parsed)
  assert.ok(summary.length > 0 && summary.length <= 2000, `summary exceeded 2000: ${summary.length}`)
  assert.ok(summary.includes("\n\n[Role-1]"))

  const restored = readStoredSynthesisEnvelope(parsed)
  assert.ok(restored)
  assert.equal(restored.headline, parsed.headline)
  assert.equal(restored.synthesizedBy, "shipyard/auto")
  assert.equal(restored.nextActions.length, 3)
})

test("OKF buildDocFields roundtrip: buildSwarmKnowledgeDocSpec produces human-reviewed fresh domain doc with web sources", () => {
  const input = sampleFallbackInput()
  const envelope = buildFallbackSynthesisEnvelope(input, FIXED_NOW)
  const saveAction = envelope.nextActions.find((a) => a.kind === "save_knowledge")

  const spec = buildSwarmKnowledgeDocSpec({
    briefId: input.briefId,
    goal: input.goal,
    context: input.context,
    envelope,
    runs: input.runs,
    urls: [
      "https://moonpay.com/commerce",
      "https://solana.com/developers",
      "https://base.org/docs",
    ],
    actionPayload: saveAction?.payload,
    nowIso: FIXED_NOW,
  })

  assert.equal(spec.frontmatter.type, "domain")
  assert.ok(spec.frontmatter.description && spec.frontmatter.description.length > 0)
  assert.equal(spec.frontmatter.stale_after, "2026-12-28")
  assert.equal(spec.frontmatter.generated.by, "agent:chief")
  assert.equal(spec.frontmatter.verified[0].by, "human:owner")
  assert.equal(spec.frontmatter.sources.length, 3)
  assert.equal(spec.frontmatter.extensions.briefId, input.briefId)

  const built = buildDocFields({
    docId: spec.docId,
    path: spec.path,
    frontmatter: spec.frontmatter,
    body: spec.body,
    now: Date.parse(FIXED_NOW),
  })

  assert.equal(built.doc_id, spec.docId)
  assert.equal(built.doc_path, `${spec.docId}.md`)
  assert.equal(built.type, "domain")
  assert.equal(built.trust_tier, "human-reviewed")
  assert.equal(built.freshness, "fresh")
  assert.equal(computeTrustTier(built.frontmatter), "human-reviewed")

  const view = documentView({
    id: "doc-row-1",
    workspace_id: "ws-1",
    owner_id: "owner-1",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
    ...built,
  })

  const reparsed = parseKnowledgeDocument(view.body, {
    path: built.doc_path,
    now: Date.parse(FIXED_NOW),
  })
  assert.equal(reparsed.contentHash, built.content_hash)
  assert.equal(reparsed.trustTier, "human-reviewed")
  assert.equal(reparsed.freshness, "fresh")
  assert.equal(reparsed.frontmatter.sources.length, 3)
  assert.equal(reparsed.frontmatter.sources[0].resource, "https://moonpay.com/commerce")
  assert.equal(reparsed.frontmatter.sources[0].extensions.type, "web")
  assert.equal(reparsed.frontmatter.extensions.briefId, input.briefId)
})

test("edge cases: handles all-failed runs, nested braces inside JSON strings, and <=60k OKF body cap", () => {
  const failedInput = sampleFallbackInput({
    runs: [
      {
        agentKey: "scout",
        agentName: "Researcher",
        status: "failed",
        output: null,
        error: "timeout waiting for upstream",
      },
      {
        agentKey: "builder",
        agentName: "Builder",
        status: "cancelled",
        output: null,
        error: "cancelled by owner",
      },
    ],
  })

  const fallback = buildFallbackSynthesisEnvelope(failedInput, FIXED_NOW)
  assert.match(fallback.headline, /^0\/2 specialists completed/)
  assert.equal(fallback.bullets.length, 2)
  assert.equal(fallback.nextActions.length, 3)

  const trickyJson = `Preface note {ignore}\n${JSON.stringify({
    headline: "Ship x402 verification middleware {v1} on Solana USDC first.",
    bullets: [{ role: "Builder", takeaway: 'Header schema {"x-payment": "solana-usdc"} verified.' }],
    nextActions: [],
  })}\nTrailing note`
  const trickyParsed = parseChiefSynthesisJson(trickyJson, failedInput, {
    synthesizedBy: "shipyard/auto",
    nowIso: FIXED_NOW,
  })
  assert.match(trickyParsed.headline, /\{v1\}/)
  assert.equal(trickyParsed.nextActions.length, 3)

  const hugeRuns = Array.from({ length: 4 }, (_, i) => ({
    agentKey: `agent-${i}`,
    agentName: `Specialist ${i}`,
    status: "succeeded",
    output: `Detailed deliverable section ${i}. `.repeat(1200),
  }))
  const hugeSpec = buildSwarmKnowledgeDocSpec({
    briefId: failedInput.briefId,
    goal: failedInput.goal,
    envelope: fallback,
    runs: hugeRuns,
    actionPayload: { docId: "/domain/swarm-Custom_Doc.md" },
    nowIso: FIXED_NOW,
  })
  assert.equal(hugeSpec.docId, "domain/swarm-custom-doc")
  assert.ok(hugeSpec.body.length <= 60_000, `expected body <= 60000, got ${hugeSpec.body.length}`)
})
