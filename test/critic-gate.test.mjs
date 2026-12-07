import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildCrossModelCriticPrompt,
  formatCritiqueProvenanceBadge,
  formatCritiqueRevisionPrompt,
  inferCriticModelFamily,
  parseCrossModelCriticJson,
  readStoredCrossModelCritique,
  shouldRunCrossModelCritique,
} from "../lib/critic-gate.ts"

test("inferCriticModelFamily distinguishes Claude, OpenAI, Hermes, DeepSeek, Qwen, Kimi, and Gemini", () => {
  assert.equal(inferCriticModelFamily("anthropic/claude-sonnet-4-6"), "claude")
  assert.equal(inferCriticModelFamily("claude-haiku-4-5"), "claude")
  assert.equal(inferCriticModelFamily("openai-main/gpt-5"), "openai")
  assert.equal(inferCriticModelFamily("o3-mini"), "openai")
  assert.equal(inferCriticModelFamily("nousresearch/hermes-4-405b"), "hermes")
  assert.equal(inferCriticModelFamily("deepseek/deepseek-chat-v3"), "deepseek")
  assert.equal(inferCriticModelFamily("qwen/qwen3-coder"), "qwen")
  assert.equal(inferCriticModelFamily("moonshotai/kimi-k2"), "kimi")
  assert.equal(inferCriticModelFamily("google/gemini-2.5-pro"), "gemini")
})

test("shouldRunCrossModelCritique gates strictly on plan mode or staged PRs with >=25c budget", () => {
  const substantive = "x".repeat(120)
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "plan",
      stagedPrCount: 0,
      budgetCents: 50,
      outputText: substantive,
    }),
    true,
  )
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "build",
      stagedPrCount: 1,
      budgetCents: 50,
      outputText: substantive,
    }),
    true,
  )
  // Ordinary build/Q&A without PR proposals stays at 0ms critic overhead
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "build",
      stagedPrCount: 0,
      budgetCents: 100,
      outputText: substantive,
    }),
    false,
  )
})

test("parseCrossModelCriticJson parses fenced JSON, derives revise vs pass from p0, and fails open on malformed text", () => {
  const revise = parseCrossModelCriticJson(
    '```json\n{"verdict":"revise","p0":["Missing workspace_id filter on query"],"p1":["Add timeout"],"summary":"Tenant isolation defect."}\n```',
    {
      authorModel: "anthropic/claude-sonnet-4-6",
      criticModel: "openai-main/gpt-5",
      costUsd: 0.0018,
    },
  )
  assert.equal(revise.verdict, "revise")
  assert.equal(revise.authorFamily, "claude")
  assert.equal(revise.criticFamily, "openai")
  assert.notEqual(revise.authorFamily, revise.criticFamily)
  assert.equal(revise.p0.length, 1)
  assert.match(
    formatCritiqueProvenanceBadge(revise),
    /Critic: openai-main\/gpt-5 vs anthropic\/claude-sonnet-4-6 · 1 P0 · 1 P1/,
  )

  const revPrompt = formatCritiqueRevisionPrompt("Build tenant query", "SELECT * FROM docs", revise)
  assert.ok(revPrompt.includes("Missing workspace_id filter"))

  // Fail-open on garbage
  const fallback = parseCrossModelCriticJson("not json at all", {
    authorModel: "claude-sonnet-4-6",
    criticModel: "gpt-4.1",
  })
  assert.equal(fallback.verdict, "pass")
  assert.deepEqual(fallback.p0, [])

  const stored = readStoredCrossModelCritique(revise)
  assert.ok(stored)
  assert.equal(stored.criticFamily, "openai")

  const built = buildCrossModelCriticPrompt({
    goal: "Add billing",
    deliverable: substantivePlan(),
    mode: "plan",
    authorModel: "claude-sonnet-4-6",
    authorFamily: "claude",
  })
  assert.ok(built.system.includes("MoonPay Commerce"))
})

function substantivePlan() {
  return "1. Add workspace_id RLS policy.\n2. Run node --test and npm run build."
}
