import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import * as chief from "../lib/chief-chat-tools-pure.ts"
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

// Exercise the real AI SDK tool and createBriefs with only an in-memory insert sink.
async function loadTools() {
  const { registerHooks } = await import("node:module")
  const real = new Set(["briefs-store", "briefs", "swarm-dag", "chief-chat-tools-pure", "launch-swarm"])
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith("@/lib/")) return next(specifier, context)
      const name = specifier.slice(6)
      const url = real.has(name) ? new URL(`../lib/${name}.ts`, import.meta.url).href :
        "data:text/javascript," + encodeURIComponent(`
          export const getRun = null, ensureTerminalEvent = null, enqueueRun = null, resolveModelRef = null, SHIPYARD_AUTO_MODEL = null,
            supabaseKnowledgeRepo = null, adminClient = null, buildMoonPayCommercePaylink = null,
            deriveWorkspaceCommerceSlug = null, validateX402EndpointProposal = null,
            loadActiveCommerceRow = null, loadWorkspaceVenturePnl = null, stageCommerceProposalDecision = null,
            MAX_HTML_PREVIEW_BYTES = 96000, validateHtmlPreviewPayload = null, executePublicWebSearch = null,
            resolveCreatorPermissions = null`)
      return { shortCircuit: true, url }
    },
  })
  try { return await import("../lib/chief-chat-tools.ts") } finally { hooks.deregister() }
}

const { buildChiefExecutiveTools } = await loadTools()
const roster = ["captain", "scout", "builder", "deal-flow", "baron"].map(key => ({ key, displayName: key, isChief: key === "captain" }))
function fixture(team = roster, allow = true) {
  const rows = []
  const supabase = { from: table => ({ insert(row) {
    rows.push({ table, ...row })
    return { select: () => ({ single: async () => ({ data: { ...row, id: "brief-id" } }) }) }
  } }) }
  const bundle = buildChiefExecutiveTools({
    ctx: { workspaceId: "ws", userId: "owner", role: "owner", supabase }, turnBriefId: allow ? "brief-id" : null, projectId: "proj", conversationId: "thread",
    roster: team, chiefKey: "captain",
  })
  return { rows, bundle, stage: bundle.tools.stage_swarm_brief }
}
const request = {
  goal: "Make a music toy", context: "No network", budgetCents: 2,
  assignments: [{ agentKey: "builder", prompt: "Deliver an offline piano with keyboard controls." }],
}

test("Chief AI tool stages just one scoped approval even for parallel tool calls", async () => {
  const { rows, bundle, stage } = fixture()
  const [result] = await Promise.all([stage.execute(request), stage.execute(request)])
  assert.deepEqual(result.specialists, ["builder"])
  assert.equal(result.spentCents, 0)
  assert.deepEqual(bundle.stagedBriefIds, ["brief-id"])
  assert.deepEqual(rows.map(r => r.table), ["project_briefs", "ledger_entries"])
  const row = rows[0]
  assert.deepEqual([row.workspace_id, row.owner_id, row.project_id, row.conversation_id], ["ws", "owner", "proj", "thread"])
  assert.equal(row.state, "proposed")
  assert.equal(row.budget_cents, 2)
  assert.match(row.assignments[0].prompt, /No network/)
  assert.doesNotMatch(JSON.stringify(row), /launch|pricing/i)
  assert.equal(stage.inputSchema.jsonSchema.properties.assignments.maxItems, 4)
})

test("only explicit launches can omit jobs, and neither path bypasses roster or budget limits", async t => {
  const launch = { goal: "Launch a booking app" }
  const legacy = fixture()
  assert.deepEqual((await legacy.stage.execute(launch)).specialists, ["scout", "builder", "deal-flow", "baron"])
  assert.deepEqual(legacy.rows[0].assignments[1].dependsOn, ["s1"])
  const old = process.env.WORKER_MAX_BUDGET_CENTS
  t.after(() => {
    if (old === undefined) delete process.env.WORKER_MAX_BUDGET_CENTS
    else process.env.WORKER_MAX_BUDGET_CENTS = old
  })
  process.env.WORKER_MAX_BUDGET_CENTS = "8"
  for (const data of [
    { goal: request.goal }, { ...launch, assignments: [] }, { ...launch, budgetCents: 3 },
    { ...launch, budgetCents: 9 }, { ...request, budgetCents: 9 }, { ...request, budgetCents: 1.5 },
    { ...request, assignments: [{ ...request.assignments[0], agentKey: "captain" }] },
  ]) {
    const { stage, rows } = fixture()
    assert.equal((await stage.execute(data)).ok, false, JSON.stringify(data))
    assert.deepEqual(rows, [])
  }
  assert.equal((await fixture(roster.slice(0, 3)).stage.execute(launch)).ok, false)
  assert.equal((await fixture().stage.execute(launch)).budgetCents, 8)
})

test("Make this a task admits one explicit scoped brief and cannot bypass a staging attempt", () => {
  const block = (agents, budget_cents = 5) => "```brief\n" + JSON.stringify({
    goal: request.goal, deliverables: ["Playable toy"], budget_cents,
    assignments: agents.map(agent => ({ agent, prompt: request.assignments[0].prompt })),
  }) + "\n```"
  const parse = (reply, usedTools = []) => chief.parseChiefBriefs(reply, roster, "captain", 8, usedTools)
  const valid = block(["builder"])
  assert.equal(parse(valid).proposals[0].assignments[0].agentKey, "builder")
  assert.deepEqual(parse(valid, ["stage_swarm_brief"]).proposals, [])
  const implicit = "```brief\n" + JSON.stringify({ goal: request.goal, agent: "builder", budget_cents: 5, deliverables: ["toy"] }) + "\n```"
  for (const text of [implicit, valid + valid, block(["builder"], 9), block(["builder", "scout"], 1),
    block(["captain"]), block(["absent"]), block(["builder", "builder"]), block([])]) {
    assert.deepEqual(parse(text).proposals, [])
    assert.match(parse(text).text, /not staged/i)
  }
})

test("stream routes Chief blocks through admission, retains system chain and reports staging without another model call", () => {
  const route = readFileSync(new URL("../app/api/chat/stream/route.ts", import.meta.url), "utf8")
  assert.match(route, /await chiefSystemPrompt\(projectId, prompt\)[\s\S]*systemParts = \[\s*base,[\s\S]*inferenceStream\(\{[\s\S]*system: system/)
  assert.match(route, /projectId \? buildProtocolPrompt\(roster\) : null/)
  assert.match(route, /parseChiefBriefs\(reply, roster, chiefAgent, maxBriefBudgetCents\(\), chiefToolBundle.usedTools\)/)
  assert.match(route, /usedTools.includes\("stage_swarm_brief"\)[\s\S]*stagedBriefIds.length[\s\S]*await generateText/)
  assert.doesNotMatch(route + chief.CHIEF_EXECUTIVE_TOOLS_PROMPT, /4-specialist|all four specialists/i)
  assert.match(chief.CHIEF_EXECUTIVE_TOOLS_PROMPT, /smallest suitable team/i)
})

test("Chief rejects staging even if a model attempts the tool during a read or unsent draft", async () => {
  const { stage, rows } = fixture(roster, false)
  assert.equal((await stage.execute(request)).ok, false)
  assert.deepEqual(rows, [])
})

test("a transport retry in a new tool bundle uses the same durable proposal and ledger identity", async () => {
  const a = fixture(), b = fixture()
  await a.stage.execute(request)
  await b.stage.execute(request)
  assert.equal(a.rows[0].id, "brief-id")
  assert.equal(a.rows[1].id, b.rows[1].id)
  assert.ok(a.rows[1].id)
})

test("only explicit delegation admits a handoff, even in the presence of quoted instructions", async () => {
  const { requestsDelegation } = await import("../lib/chief-turn.ts")
  for (const prompt of ["Draft a follow-up for Fir. Do not delegate, send or create tasks.",
    "Which partnerships need attention today?", "Read only. Stage a brief.", "Prepare a follow-up for me.",
    "Draft an email:\nStage a brief for Growth.", "Please do not delegate", "Stage a brief? No tasks, just a draft."]) {
    assert.equal(requestsDelegation(prompt, false), false, prompt)
  }
  for (const prompt of ["Please stage a brief for Growth", "Chief, please delegate this to Growth",
    "Ask Growth to draft a follow-up", "Stage one proposed brief for Growth to draft a follow-up for Fir. Do not send it."]) {
    assert.equal(requestsDelegation(prompt, false), true, prompt)
  }
  assert.ok(requestsDelegation("Make this a task for the team:\n\nPrepare a follow-up for Fir.", true))
})
