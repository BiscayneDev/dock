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

// ── Task 6: hard gate on unresolved cross-model P0s ──────────────────────────
import {
  applyReverifiedCritique,
  decideCriticGate,
  evaluateCriticHardGate,
  unavailableCritique,
} from "../lib/critic-gate.ts"

const withP0 = () =>
  parseCrossModelCriticJson('{"p0":["tenant leak in /api/x"],"p1":[],"summary":"leak"}', {
    authorModel: "anthropic/claude-opus-5.5",
    criticModel: "openai/gpt-5.4-mini",
    costUsd: 0.01,
  })
const clean = () =>
  parseCrossModelCriticJson('{"p0":[],"p1":["edge"],"summary":"ok"}', {
    authorModel: "anthropic/claude-opus-5.5",
    criticModel: "openai/gpt-5.4-mini",
    costUsd: 0.02,
  })

test("evaluateCriticHardGate blocks real P0s, honours explicit override, ignores missing critiques", () => {
  assert.deepEqual(evaluateCriticHardGate(null), { blocked: false, reason: null, p0: [], unavailable: false, overridden: false })
  const blocked = evaluateCriticHardGate(withP0())
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.reason, "unresolved_critic_p0")
  assert.deepEqual(blocked.p0, ["tenant leak in /api/x"])
  const over = evaluateCriticHardGate(withP0(), { overrideCritique: true })
  assert.equal(over.blocked, false)
  assert.equal(over.overridden, true)
  // A truthy non-boolean is not an override.
  assert.equal(evaluateCriticHardGate(withP0(), { overrideCritique: "yes" }).blocked, true)
  assert.equal(evaluateCriticHardGate(clean()).blocked, false)
})

test("unavailable critiques fail open with a visible badge and never block", () => {
  const u = unavailableCritique({ authorModel: "anthropic/claude-opus-5.5" })
  const g = evaluateCriticHardGate(u)
  assert.equal(g.blocked, false)
  assert.equal(g.unavailable, true)
  assert.equal(formatCritiqueProvenanceBadge(u), "Critique unavailable")
  const unparsable = parseCrossModelCriticJson("not json", { authorModel: null, criticModel: null })
  assert.equal(unparsable.unavailable, true)
  assert.equal(readStoredCrossModelCritique(JSON.parse(JSON.stringify(u))).unavailable, true)
})

test("applyReverifiedCritique stamps the post-revision artifact", () => {
  const merged = applyReverifiedCritique(withP0(), clean())
  assert.deepEqual(merged.p0, [])
  assert.equal(merged.revised, true)
  assert.equal(merged.reverified, true)
  assert.deepEqual(merged.preRevisionP0, ["tenant leak in /api/x"])
  assert.ok(Math.abs(merged.costUsd - 0.03) < 1e-9)
  assert.match(formatCritiqueProvenanceBadge(merged), /revised, re-verified/)
  // Re-verify timed out: the original P0s stand.
  const timedOut = applyReverifiedCritique(withP0(), null)
  assert.deepEqual(timedOut.p0, ["tenant leak in /api/x"])
  assert.equal(timedOut.reverified, false)
  assert.equal(evaluateCriticHardGate(timedOut).blocked, true)
  // Round-trips through storage.
  const stored = readStoredCrossModelCritique(JSON.parse(JSON.stringify(merged)))
  assert.equal(stored.reverified, true)
  assert.deepEqual(stored.preRevisionP0, ["tenant leak in /api/x"])
})

test("decideCriticGate covers every PATCH branch: 409, override note, 503, kill switch, non-approvals", () => {
  const base = { loadError: false, overrideCritique: false, gateEnabled: true }
  const block = decideCriticGate({ ...base, status: "approved", critique: withP0() })
  assert.equal(block.kind, "block")
  assert.equal(block.status, 409)
  assert.equal(block.body.error, "unresolved_critic_p0")
  assert.deepEqual(block.body.p0, ["tenant leak in /api/x"])
  assert.equal(decideCriticGate({ ...base, status: "edited_accepted", critique: withP0() }).kind, "block")

  const over = decideCriticGate({ ...base, overrideCritique: true, status: "approved", critique: withP0() })
  assert.equal(over.kind, "allow")
  assert.match(over.auditNote, /^Approved despite 1 unresolved critic P0: tenant leak/)

  const err = decideCriticGate({ ...base, loadError: true, status: "approved", critique: null })
  assert.equal(err.kind, "error")
  assert.equal(err.status, 503)

  assert.deepEqual(decideCriticGate({ ...base, gateEnabled: false, status: "approved", critique: withP0() }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "changes_requested", critique: withP0() }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "snoozed", loadError: true, critique: null }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "approved", critique: null }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "approved", critique: clean() }), { kind: "allow", auditNote: null })
  assert.deepEqual(
    decideCriticGate({ ...base, status: "approved", critique: unavailableCritique({ authorModel: null }) }),
    { kind: "allow", auditNote: "Approved with critique unavailable" },
  )
})
