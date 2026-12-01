import test from "node:test"
import assert from "node:assert/strict"
import {
  buildSpecialistSystemBlock,
  deriveLessonFromDecisionVerdict,
  formatCraftLessonContent,
  parseCraftLessonContent,
  resolveSpecialistArchetype,
  selectRelevantCraftLessons,
} from "../lib/specialist-craft.ts"
import { isBetaPathAllowed } from "../lib/owner-gate.ts"
import { TEAM_TEMPLATES } from "../lib/agent-templates.ts"

test("resolveSpecialistArchetype maps specialist handles, roles, and tags to elite craft charters", () => {
  assert.equal(resolveSpecialistArchetype({ isChief: true, runtimeAgent: "atlas" }), "chief")
  assert.equal(resolveSpecialistArchetype({ runtimeAgent: "builder" }), "builder")
  assert.equal(resolveSpecialistArchetype({ runtimeAgent: "scout" }), "researcher")
  assert.equal(resolveSpecialistArchetype({ runtimeAgent: "deal-flow" }), "designer")
  assert.equal(resolveSpecialistArchetype({ runtimeAgent: "baron" }), "operations")
  assert.equal(
    resolveSpecialistArchetype({ runtimeAgent: "custom-1", role: "Security & Backend Architect" }),
    "builder",
  )
  assert.equal(
    resolveSpecialistArchetype({ runtimeAgent: "custom-2", tags: ["ui", "brand"] }),
    "designer",
  )
})

test("formatCraftLessonContent and parseCraftLessonContent scrub secrets, strip emoji, and round-trip", () => {
  const fakePat = ["github", "pat", "secret99999"].join("_")
  const formatted = formatCraftLessonContent({
    agentKey: "@Builder",
    rule: `Never commit ${fakePat} 🚀; write pure modules in lib/ testable via node --test.`,
  })
  assert.ok(formatted)
  assert.ok(!formatted.includes(fakePat))
  assert.ok(!formatted.includes("🚀"))

  const parsed = parseCraftLessonContent(formatted)
  assert.deepEqual(parsed, {
    agentKey: "builder",
    rule: "Never commit [REDACTED] ; write pure modules in lib/ testable via node --test.",
  })
})

test("deriveLessonFromDecisionVerdict captures changes_requested reasons and coaching notes while ignoring auto-receipts", () => {
  const rejected = deriveLessonFromDecisionVerdict({
    decisionTitle: "Add billing webhook",
    decisionKind: "github_pr",
    status: "changes_requested",
    reason: "Do not add Stripe; use MoonPay Commerce paylinks and x402.",
    agentKey: "builder",
  })
  assert.ok(rejected)
  assert.equal(rejected.agentKey, "builder")
  assert.ok(rejected.rule.includes("Founder review correction (Add billing webhook)"))
  assert.ok(rejected.rule.includes("MoonPay Commerce"))

  // Auto-generated GitHub execution note with no human text should NOT create a lesson
  const autoReceiptOnly = deriveLessonFromDecisionVerdict({
    decisionTitle: "Fix nav",
    status: "approved",
    note: "Executed on GitHub (Draft PR #42): https://github.com/org/repo/pull/42",
    agentKey: "builder",
  })
  assert.equal(autoReceiptOnly, null)
})

test("selectRelevantCraftLessons prioritizes agent-specific rules ahead of team rules and deduplicates", () => {
  const selected = selectRelevantCraftLessons(
    [
      { id: "1", agentKey: "team", rule: "Keep prose concise and cite sources.", createdAt: "2026-11-30T01:00:00Z" },
      { id: "2", agentKey: "scout", rule: "Prefer primary pricing pages over blog posts.", createdAt: "2026-11-30T02:00:00Z" },
      { id: "3", agentKey: "builder", rule: "Builder-only rule.", createdAt: "2026-11-30T03:00:00Z" },
      { id: "4", agentKey: "scout", rule: "prefer primary pricing pages over blog posts.", createdAt: "2026-11-30T04:00:00Z" },
    ],
    "scout",
  )

  assert.equal(selected.length, 2)
  assert.equal(selected[0].id, "2")
  assert.equal(selected[1].id, "1")
})

test("buildSpecialistSystemBlock injects identity, archetype charter, and learned feedback rules", () => {
  const block = buildSpecialistSystemBlock({
    displayName: "Builder",
    runtimeAgent: "builder",
    role: "Product & engineering specs",
    persona: "Ship verified TypeScript.",
    lessons: [
      {
        id: "l1",
        agentKey: "builder",
        rule: "Keep pure logic in zero-import lib/ modules.",
        createdAt: "2026-11-30T00:00:00Z",
      },
    ],
  })

  assert.ok(block.includes("SPECIALIST IDENTITY: Builder — Product & engineering specs."))
  assert.ok(block.includes("OPERATING STANDARD — CHIEF ENGINEER CRAFT:"))
  assert.ok(block.includes("WORKSPACE CRAFT FEEDBACK & LEARNED PREFERENCES"))
  assert.ok(block.includes("- Keep pure logic in zero-import lib/ modules."))
})

test("Option B & anti-slop invariants: /api/connect/readiness and /api/agents/feedback are beta-allowed, TEAM_TEMPLATES carry zero emoji", () => {
  assert.equal(isBetaPathAllowed("/api/connect/readiness"), true)
  assert.equal(isBetaPathAllowed("/api/agents/feedback"), true)
  assert.equal(isBetaPathAllowed("/api/invites"), false)

  const emojiRe = /\p{Extended_Pictographic}/u
  for (const team of TEAM_TEMPLATES) {
    assert.equal(emojiRe.test(team.icon), false, `${team.id} icon must be emoji-free`)
    for (const agent of team.agents) {
      assert.equal(emojiRe.test(agent.emoji), false, `${team.id}/${agent.id} must be emoji-free`)
    }
  }
})
