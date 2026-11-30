import assert from "node:assert/strict"
import test from "node:test"
import {
  clampChiefSwarmBudgetCents,
  normalizeChiefSwarmGoal,
  rankKnowledgeDocsForQuery,
} from "../lib/chief-chat-tools-pure.ts"

test("rankKnowledgeDocsForQuery prioritizes title and tag matches and respects limit", () => {
  const docs = [
    {
      docId: "domain/pricing-guardrails",
      title: "x402 USDC Pricing Guardrails",
      type: "domain",
      trustTier: "human-reviewed",
      tags: ["x402", "usdc"],
      description: "Solana first, Base second",
      body: "Set channel settlement minimum to $0.01 USDC.",
    },
    {
      docId: "domain/competitor-landscape",
      title: "Competitor Landscape",
      type: "domain",
      trustTier: "agent-draft",
      tags: ["market"],
      description: "General notes",
      body: "Mentions usdc once in body.",
    },
  ]

  const hits = rankKnowledgeDocsForQuery(docs, "x402 usdc pricing", 5)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].docId, "domain/pricing-guardrails")
  assert.ok(hits[0].score > hits[1].score)
})

test("normalizeChiefSwarmGoal rejects tiny goals and caps length at 280 chars", () => {
  assert.equal(normalizeChiefSwarmGoal("short").ok, false)
  const valid = normalizeChiefSwarmGoal("  Benchmark top 3 x402 inference gateways and propose launch pricing  ")
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.goal, "Benchmark top 3 x402 inference gateways and propose launch pricing")
  }
  const huge = normalizeChiefSwarmGoal("A".repeat(400))
  assert.equal(huge.ok, true)
  if (huge.ok) {
    assert.ok(huge.goal.length <= 280)
  }
})

test("clampChiefSwarmBudgetCents defaults to 40c and clamps within 4c..200c", () => {
  assert.equal(clampChiefSwarmBudgetCents(undefined), 40)
  assert.equal(clampChiefSwarmBudgetCents(1), 4)
  assert.equal(clampChiefSwarmBudgetCents(5000), 200)
  assert.equal(clampChiefSwarmBudgetCents(75), 75)
})
