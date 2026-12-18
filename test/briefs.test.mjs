// Project briefs and ledger rules (central thread v1).
// Run: node --test test/briefs.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  stripBriefBlocks,
  parseBriefBlocks,
  parseMention,
  validateBrief,
  canApprove,
  canCancel,
  outcomeForRun,
  composeRunPrompt,
  detectRiskFlags,
} from "../lib/briefs.ts"

const MAX = 2000
const fence = (json) => "```brief\n" + json + "\n```"

test("parse: a valid brief block becomes a proposal and is removed from the visible text", () => {
  const text = `On it, I'll draft the page.\n\n${fence(
    JSON.stringify({ goal: "Draft landing page", deliverables: ["index.html"], budget_cents: 150 }),
  )}`
  const parsed = parseBriefBlocks(text, MAX)
  assert.equal(parsed.proposals.length, 1)
  assert.equal(parsed.proposals[0].goal, "Draft landing page")
  assert.equal(parsed.proposals[0].budgetCents, 150)
  assert.equal(parsed.text, "On it, I'll draft the page.")
  assert.deepEqual(parsed.rejected, [])
})

test("parse: budget is clamped to the server cap, never raised", () => {
  const p = validateBrief({ goal: "x", deliverables: ["y"], budget_cents: 999999 }, 500)
  assert.equal(p.budgetCents, 500)
})

test("parse: missing budget gets the default", () => {
  const p = validateBrief({ goal: "x", deliverables: ["y"] }, MAX)
  assert.equal(p.budgetCents, 100)
})

test("parse: invalid JSON, no goal, no deliverables and bad budget are rejected with a reason", () => {
  const text = [
    fence("{not json"),
    fence(JSON.stringify({ deliverables: ["y"] })),
    fence(JSON.stringify({ goal: "x", deliverables: [] })),
    fence(JSON.stringify({ goal: "x", deliverables: ["y"], budget_cents: -5 })),
  ].join("\n")
  const parsed = parseBriefBlocks(text, MAX)
  assert.equal(parsed.proposals.length, 0)
  assert.equal(parsed.rejected.length, 4)
})

test("parse: unknown risk flags are ignored, detected risks are added", () => {
  const p = validateBrief(
    { goal: "Email the list about the launch", deliverables: ["draft"], risk_flags: ["bogus", "deletes_data"] },
    MAX,
  )
  assert.ok(p.riskFlags.includes("deletes_data"))
  assert.ok(p.riskFlags.includes("contacts_people"))
  assert.ok(p.riskFlags.includes("publishes_externally"))
  assert.ok(!p.riskFlags.includes("bogus"))
})

test("strip: an unfinished brief block while streaming is hidden", () => {
  assert.equal(stripBriefBlocks("Sure.\n```brief\n{\"goal\": \"wr"), "Sure.")
})

test("strip: plain text with no block is unchanged", () => {
  assert.equal(stripBriefBlocks("What's the price?"), "What's the price?")
})

test("mention: a leading @agent routes to that agent and strips the token", () => {
  const roster = [
    { key: "scout", displayName: "Scout" },
    { key: "vic", displayName: "Vic" },
    { key: "deal-flow", displayName: "Deal Flow" },
  ]
  assert.deepEqual(parseMention("@scout find three competitors", roster), {
    agentKey: "scout",
    text: "find three competitors",
  })
  assert.deepEqual(parseMention("@DealFlow, price this", roster), { agentKey: "deal-flow", text: "price this" })
})

test("mention: unknown or mid-sentence mentions do not route", () => {
  const roster = [{ key: "scout", displayName: "Scout" }]
  assert.deepEqual(parseMention("@nobody do it", roster), { agentKey: null, text: "@nobody do it" })
  assert.deepEqual(parseMention("ask @scout", roster), { agentKey: null, text: "ask @scout" })
})

test("state: only proposed briefs can be approved or cancelled", () => {
  assert.equal(canApprove("proposed"), true)
  assert.equal(canCancel("proposed"), true)
  for (const s of ["approved", "running", "succeeded", "failed", "cancelled"]) {
    assert.equal(canApprove(s), false, `${s} must not approve`)
    assert.equal(canCancel(s), false, `${s} must not cancel`)
  }
})

test("outcome: succeeded maps to succeeded + run_succeeded; failed and cancelled map to failed + run_failed", () => {
  assert.deepEqual(outcomeForRun("succeeded"), { briefState: "succeeded", ledgerKind: "run_succeeded" })
  assert.deepEqual(outcomeForRun("failed"), { briefState: "failed", ledgerKind: "run_failed" })
  assert.deepEqual(outcomeForRun("cancelled"), { briefState: "failed", ledgerKind: "run_failed" })
})

test("run prompt: carries goal, deliverables, budget and the approved risks", () => {
  const prompt = composeRunPrompt({
    goal: "Ship pricing page",
    context: "Usage-based pricing.",
    deliverables: ["page.tsx", "copy.md"],
    budgetCents: 250,
    riskFlags: ["spends_money"],
  })
  assert.match(prompt, /Goal: Ship pricing page/)
  assert.match(prompt, /1\. page\.tsx/)
  assert.match(prompt, /2\.50 USD/)
  assert.match(prompt, /spends money/)
})

test("risk detection: plain analysis has no flags", () => {
  assert.deepEqual(detectRiskFlags("Compare three pricing models and summarise"), [])
})

test("chief: the flagged chief wins, then the first roster entry, and no name is assumed", async () => {
  const { pickChief } = await import("../lib/briefs.ts")
  const roster = [
    { key: "scout", displayName: "Scout", isChief: false },
    { key: "ops-lead", displayName: "Quinn", isChief: true },
  ]
  assert.equal(pickChief(roster).key, "ops-lead")
  assert.equal(pickChief([{ key: "scout", displayName: "Scout", isChief: false }]).key, "scout")
  assert.equal(pickChief([]), null)
})

// ── Monthly spend cap ──
import { monthStartIso, validateCapCents, checkMonthlyCap, MAX_MONTHLY_CAP_CENTS } from "../lib/briefs.ts"

test("cap window: resets at the start of the UTC month", () => {
  assert.equal(monthStartIso(new Date("2026-10-22T10:00:00Z")), "2026-10-01T00:00:00.000Z")
  assert.equal(monthStartIso(new Date("2026-10-31T23:59:59Z")), "2026-10-01T00:00:00.000Z")
  assert.equal(monthStartIso(new Date("2026-11-01T00:00:00Z")), "2026-11-01T00:00:00.000Z")
})

test("cap validation: null clears; whole cents from 0 to the ceiling only", () => {
  assert.equal(validateCapCents(null), null)
  assert.equal(validateCapCents(0), 0)
  assert.equal(validateCapCents(MAX_MONTHLY_CAP_CENTS), MAX_MONTHLY_CAP_CENTS)
  assert.equal(typeof validateCapCents(-1), "string")
  assert.equal(typeof validateCapCents(1.5), "string")
  assert.equal(typeof validateCapCents("500"), "string")
  assert.equal(typeof validateCapCents(MAX_MONTHLY_CAP_CENTS + 1), "string")
})

test("cap check: no cap always passes; spent plus reserved must fit under the cap", () => {
  assert.equal(checkMonthlyCap({ capCents: null, spentCents: 999999, reservedCents: 999999 }).ok, true)
  assert.equal(checkMonthlyCap({ capCents: 1000, spentCents: 400, reservedCents: 600 }).ok, true, "exactly at the cap passes")
  const over = checkMonthlyCap({ capCents: 1000, spentCents: 400, reservedCents: 601 })
  assert.equal(over.ok, false)
  assert.equal(over.remainingCents, -1)
})

// ── Task assignments (one task, one or more subagents) ──
import { buildProtocolPrompt, MAKE_TASK_INSTRUCTION, assignmentRunPrompt, MAX_ASSIGNMENTS } from "../lib/briefs.ts"

test("assignments: explicit list is kept in order, each with its own prompt and skills", () => {
  const p = validateBrief(
    {
      goal: "Launch the waitlist page",
      deliverables: ["page", "copy"],
      assignments: [
        { agent: "builder", prompt: "Build the page.", skills: ["frontend-design"] },
        { agent: "scout", prompt: "Write the launch copy." },
      ],
    },
    MAX,
  )
  assert.equal(p.assignments.length, 2)
  assert.equal(p.assignments[0].agentKey, "builder")
  assert.deepEqual(p.assignments[0].skills, ["frontend-design"])
  assert.deepEqual(p.assignments[1].skills, [])
  assert.equal(p.agentKey, "builder", "first assignee is the task's agent_key")
})

test("assignments: no list means one assignment with the standard prompt", () => {
  const p = validateBrief({ goal: "Research pricing", deliverables: ["table"], agent: "scout" }, MAX)
  assert.equal(p.assignments.length, 1)
  assert.equal(p.assignments[0].agentKey, "scout")
  assert.match(p.assignments[0].prompt, /Goal: Research pricing/)
})

test("assignments: an empty prompt, a bad key, or too many entries reject the block", () => {
  assert.equal(typeof validateBrief({ goal: "x", deliverables: ["y"], assignments: [{ agent: "scout", prompt: "  " }] }, MAX), "string")
  assert.equal(typeof validateBrief({ goal: "x", deliverables: ["y"], assignments: [{ agent: "Bad Key!", prompt: "p" }] }, MAX), "string")
  const many = Array.from({ length: MAX_ASSIGNMENTS + 1 }, () => ({ agent: "scout", prompt: "p" }))
  assert.equal(typeof validateBrief({ goal: "x", deliverables: ["y"], assignments: many }, MAX), "string")
})

test("assignments: id and dependsOn are preserved through validation", () => {
  const p = validateBrief(
    {
      goal: "Launch the waitlist page",
      deliverables: ["page"],
      assignments: [
        { id: "research", agent: "scout", prompt: "Research." },
        { id: "build", agent: "builder", prompt: "Build.", dependsOn: ["research"] },
      ],
    },
    MAX,
  )
  assert.equal(typeof p, "object")
  assert.equal(p.assignments[0].id, "research")
  assert.equal(p.assignments[0].dependsOn, undefined)
  assert.deepEqual(p.assignments[1].dependsOn, ["research"])
})

test("assignments: landingBinding plain object is preserved and non-object/array values are ignored", () => {
  const p = validateBrief(
    {
      goal: "Build landing page",
      deliverables: ["index.html"],
      assignments: [
        {
          id: "build",
          agent: "builder",
          prompt: "Build hero and pricing.",
          landingBinding: { repo: "shipyard/web", path: "public/index.html" },
        },
        {
          id: "review",
          agent: "scout",
          prompt: "Audit copy.",
          landingBinding: ["invalid-array"],
        },
      ],
    },
    MAX,
  )
  assert.equal(typeof p, "object")
  assert.deepEqual(p.assignments[0].landingBinding, { repo: "shipyard/web", path: "public/index.html" })
  assert.equal(p.assignments[1].landingBinding, undefined)
})

test("assignments: unknown or cyclic dependencies reject the block", () => {
  const unknown = validateBrief(
    {
      goal: "x",
      deliverables: ["y"],
      assignments: [
        { id: "a", agent: "scout", prompt: "p" },
        { id: "b", agent: "builder", prompt: "p", dependsOn: ["ghost"] },
      ],
    },
    MAX,
  )
  assert.equal(typeof unknown, "string")
  assert.match(unknown, /unknown dependency/)

  const cyclic = validateBrief(
    {
      goal: "x",
      deliverables: ["y"],
      assignments: [
        { id: "a", agent: "scout", prompt: "p", dependsOn: ["b"] },
        { id: "b", agent: "builder", prompt: "p", dependsOn: ["a"] },
      ],
    },
    MAX,
  )
  assert.equal(typeof cyclic, "string")
  assert.match(cyclic, /cycle detected/)
})

test("assignments: run prompt carries skills, budget and the report contract", () => {
  const text = assignmentRunPrompt({ prompt: "Do X.", skills: ["summarize"] }, 250, ["spends_money"])
  assert.match(text, /^Do X\./)
  assert.match(text, /Skills to use if available: summarize/)
  assert.match(text, /2\.50 USD/)
  assert.match(text, /Report what you produced/)
})

test("protocol: the chief sees the roster, the assignment shape and its distilling role", () => {
  const text = buildProtocolPrompt([{ key: "builder", displayName: "Builder" }, { key: "scout", displayName: "Scout" }])
  assert.match(text, /"builder": Builder/)
  assert.match(text, /"assignments"/)
  assert.match(text, /distill the owner's request/)
  assert.match(MAKE_TASK_INSTRUCTION, /Read the whole thread above/)
})

// ── Swarm fan-in synthesis ──
import { SPECIALIST_LABELS, composeSwarmSynthesis } from "../lib/briefs.ts"

test("swarm synthesis: SPECIALIST_LABELS covers the 4 launch specialist keys", () => {
  assert.deepEqual(SPECIALIST_LABELS, {
    scout: "Researcher",
    builder: "Builder",
    "deal-flow": "Growth",
    baron: "Operations",
  })
})

test("swarm synthesis: 4/4 succeeded builds fullMarkdown with trimmed top headings and crisp summary", () => {
  const { summary, fullMarkdown } = composeSwarmSynthesis("Ship x402 API gateway", [
    {
      agentKey: "scout",
      status: "succeeded",
      output: "# Competitor Matrix\n\nTop 5 alternatives lack native Solana USDC settlement.\n\n| Name | Price |\n| --- | --- |\n| Kong | $99/mo |",
    },
    {
      agentKey: "builder",
      agentName: "Forge",
      status: "succeeded",
      output: "## MVP Architecture\nCore proxy verifies x402 payment proof in <15ms before upstream forwarding.",
    },
    {
      agentKey: "deal-flow",
      status: "succeeded",
      output: "- Launch wedge: open-source middleware repo + 3 founder demo threads.",
    },
    {
      agentKey: "baron",
      status: "succeeded",
      output: "Gross margin holds at 78% at $0.002/call floor with hard $20/mo workspace caps.",
    },
  ])

  assert.ok(fullMarkdown.startsWith("# Swarm deliverable — Ship x402 API gateway\n\n"))
  assert.match(fullMarkdown, /4\/4 specialists succeeded/)
  assert.match(fullMarkdown, /## Researcher\n\nTop 5 alternatives/)
  assert.doesNotMatch(fullMarkdown, /# Competitor Matrix/)
  assert.match(fullMarkdown, /## Forge\n\nCore proxy verifies/)
  assert.doesNotMatch(fullMarkdown, /## MVP Architecture/)
  assert.match(fullMarkdown, /## Growth/)
  assert.match(fullMarkdown, /## Operations/)
  assert.ok(fullMarkdown.length <= 8000)

  assert.match(summary, /\[Researcher\] Top 5 alternatives lack native Solana USDC settlement\./)
  assert.match(summary, /· \[Builder\] Core proxy verifies x402 payment proof/)
  assert.match(summary, /· \[Growth\] Launch wedge: open-source middleware repo/)
  assert.match(summary, /· \[Operations\] Gross margin holds at 78%/)
  assert.ok(summary.length <= 2000)
})

test("swarm synthesis: partial failure keeps succeeded takeaways in summary and surfaces failure reason in markdown", () => {
  const { summary, fullMarkdown } = composeSwarmSynthesis("Validate pricing tiers", [
    {
      agentKey: "scout",
      status: "succeeded",
      output: "Benchmarked 5 tools clustering around $19–$49/mo.",
    },
    {
      agentKey: "builder",
      status: "failed",
      output: null,
      error: "budget",
    },
  ])

  assert.match(fullMarkdown, /1\/2 specialists succeeded/)
  assert.match(fullMarkdown, /## Researcher\n\nBenchmarked 5 tools/)
  assert.match(fullMarkdown, /## Builder[\s\S]*budget/)
  assert.match(summary, /\[Researcher\] Benchmarked 5 tools clustering around \$19–\$49\/mo\./)
  assert.doesNotMatch(summary, /\[Builder\]/)
})

test("swarm synthesis: enforces <=2000 summary cap and <=8000 fullMarkdown cap on oversized outputs", () => {
  const giantLine = "Concrete finding with numbers and tables ".repeat(40)
  const giantBody = `${giantLine}\n\n${"Detailed section row | value | metric\n".repeat(120)}`
  const { summary, fullMarkdown } = composeSwarmSynthesis("Stress test caps", [
    { agentKey: "scout", status: "succeeded", output: giantBody },
    { agentKey: "builder", status: "succeeded", output: giantBody },
    { agentKey: "deal-flow", status: "succeeded", output: giantBody },
    { agentKey: "baron", status: "succeeded", output: giantBody },
  ])

  assert.ok(summary.length > 0 && summary.length <= 2000, `summary length ${summary.length} exceeded 2000`)
  assert.ok(fullMarkdown.length > 0 && fullMarkdown.length <= 8000, `fullMarkdown length ${fullMarkdown.length} exceeded 8000`)
  assert.match(summary, /\[Researcher\]/)
  assert.match(summary, /\[Builder\]/)
  assert.match(summary, /\[Growth\]/)
  assert.match(summary, /\[Operations\]/)
  assert.match(fullMarkdown, /## Researcher/)
  assert.match(fullMarkdown, /## Operations/)
})

test("swarm synthesis: skips horizontal rules, metadata headers, and conversational acks to extract real findings", () => {
  const { summary } = composeSwarmSynthesis("Usage-based x402 API metering", [
    {
      agentKey: "scout",
      status: "succeeded",
      output: "# Market Brief\n---\n**Research Date:** 2026-11-28\n**Scope:** x402 API metering\n\nMetronome and Lago price developer metering between $0.001 and $0.01 per billable event.",
    },
    {
      agentKey: "baron",
      status: "succeeded",
      output: "Understood. I'll proceed with conservative unit economics.\n\nTarget 82% gross margin by settling USDC per-call over Solana x402 with a $0.40 brief cap.",
    },
  ])

  assert.match(summary, /\[Researcher\] Metronome and Lago price developer metering/)
  assert.match(summary, /\[Operations\] Target 82% gross margin/)
  assert.doesNotMatch(summary, /Research Date|Understood/)
})
