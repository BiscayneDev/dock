// Launch Swarm Brief composer (pure, zero runtime imports).
// Run: node --test test/launch-swarm.test.mjs
import { test } from "node:test"
import * as swarm from "../lib/launch-swarm.ts"
import assert from "node:assert/strict"
import {
  DEFAULT_SPECIALIST_ROLE_MAP,
  LAUNCH_SPECIALIST_KEYS,
  LAUNCH_SPECIALIST_ROLES,
  composeLaunchSwarmBrief,
} from "../lib/launch-swarm.ts"

test("specialist role map: maps the 4 default keys to Researcher, Builder, Growth, Operations", () => {
  assert.deepEqual(LAUNCH_SPECIALIST_KEYS, ["scout", "builder", "deal-flow", "baron"])
  assert.deepEqual(DEFAULT_SPECIALIST_ROLE_MAP, {
    scout: "Researcher",
    builder: "Builder",
    "deal-flow": "Growth",
    baron: "Operations",
  })
  assert.match(LAUNCH_SPECIALIST_ROLES.scout.focus, /competitor/i)
  assert.match(LAUNCH_SPECIALIST_ROLES.builder.focus, /architecture/i)
  assert.match(LAUNCH_SPECIALIST_ROLES["deal-flow"].focus, /customer/i)
  assert.match(LAUNCH_SPECIALIST_ROLES.baron.focus, /economics/i)
})

test("composeLaunchSwarmBrief: returns null when goal is missing or blank (never invents a goal)", () => {
  assert.equal(composeLaunchSwarmBrief({ goal: "" }), null)
  assert.equal(composeLaunchSwarmBrief({ goal: "   \n\t  " }), null)
})

test("composeLaunchSwarmBrief: launch goal produces the full 4-specialist set, $0.40 default budget, [] riskFlags", () => {
  const goal = "Launch a booking app that fills empty chairs for independent barbers"
  const brief = composeLaunchSwarmBrief({ goal })
  assert.ok(brief)
  assert.equal(brief.goal, goal)
  assert.equal(brief.budgetCents, 40)
  assert.equal(brief.agentKey, "scout")
  assert.deepEqual(brief.riskFlags, [])
  assert.equal(brief.deliverables.length, 4)
  for (const d of brief.deliverables) {
    assert.ok(d.length > 0 && d.length < 120, `deliverable must be <120 chars: ${d}`)
  }
  assert.ok(brief.context.length > 0 && brief.context.length < 1200)
  assert.equal(brief.assignments.length, 4)
  assert.deepEqual(
    brief.assignments.map((a) => a.agentKey),
    ["scout", "builder", "deal-flow", "baron"],
  )

  for (const a of brief.assignments) {
    assert.ok(a.prompt.length > 50 && a.prompt.length <= 1500, `prompt length out of range for ${a.agentKey}: ${a.prompt.length}`)
    assert.match(a.prompt, /booking app/)
    assert.match(a.prompt, /web_search|webfetch|write_deliverable/)
    assert.match(a.prompt, /table|checklist/i)
    assert.doesNotMatch(a.prompt, /\bvic\b/i)
    assert.doesNotMatch(a.prompt, /\bstripe\b/i)
  }
  assert.doesNotMatch(brief.context, /\bvic\b/i)
  assert.doesNotMatch(brief.context, /\bstripe\b/i)
})

test("composeLaunchSwarmBrief: a bugfix gets one builder, not a growth plan", () => {
  const brief = composeLaunchSwarmBrief({ goal: "Fix the crash in the billing webhook" })
  assert.ok(brief)
  assert.deepEqual(brief.assignments.map((a) => a.agentKey), ["builder"])
  assert.equal(brief.deliverables.length, 1)
  assert.match(brief.assignments[0].prompt, /Fix the crash/)
})

test("composeLaunchSwarmBrief: stable step ids and scout-first dependencies", () => {
  const brief = composeLaunchSwarmBrief({ goal: "Launch a booking app for independent barbers" })
  assert.ok(brief)
  assert.deepEqual(brief.assignments.map((a) => a.id), ["s1", "s2", "s3", "s4"])
  assert.deepEqual(brief.assignments.map((a) => a.dependsOn ?? []), [[], ["s1"], ["s1"], ["s1"]])

  const research = composeLaunchSwarmBrief({ goal: "Research competitors and their pricing for AI notetakers" })
  assert.ok(research)
  assert.deepEqual(research.assignments.map((a) => a.agentKey), ["scout", "baron"])
  assert.deepEqual(research.assignments.map((a) => a.dependsOn ?? []), [[], ["s1"]])

  const fix = composeLaunchSwarmBrief({ goal: "Fix the crash in the billing webhook" })
  assert.ok(fix)
  assert.deepEqual(fix.assignments.map((a) => a.id), ["s1"])
  assert.deepEqual(fix.assignments[0].dependsOn ?? [], [])
})

test("composeLaunchSwarmBrief: clamps goal to 280 chars and budgetCents to 4..2000", () => {
  const longGoal = "Ship ".repeat(80)
  const low = composeLaunchSwarmBrief({ goal: longGoal, budgetCents: 1 })
  assert.ok(low)
  assert.equal(low.goal.length, 280)
  assert.equal(low.budgetCents, 4)

  const high = composeLaunchSwarmBrief({ goal: "Valid goal", budgetCents: 9999 })
  assert.ok(high)
  assert.equal(high.budgetCents, 2000)

  const exact = composeLaunchSwarmBrief({ goal: "Valid goal", budgetCents: 120 })
  assert.ok(exact)
  assert.equal(exact.budgetCents, 120)

  const nanBudget = composeLaunchSwarmBrief({ goal: "Valid goal", budgetCents: Number.NaN })
  assert.ok(nanBudget)
  assert.equal(nanBudget.budgetCents, 40)
})

test("composeLaunchSwarmBrief: resolves matching non-chief roster keys and falls back cleanly", () => {
  const brief = composeLaunchSwarmBrief({
    goal: "Autonomous code review service",
    roster: [
      { key: "scout", displayName: "Chief Scout", isChief: true },
      { key: "builder", displayName: "Forge", isChief: false },
      { key: "deal-flow", displayName: "Pipeline", isChief: false },
    ],
  })
  assert.ok(brief)
  assert.deepEqual(
    brief.assignments.map((a) => a.agentKey),
    ["scout", "builder", "deal-flow", "baron"],
  )
})

test("composeLaunchSwarmBrief: tailors context and prompts to profile fields & rules while omitting empty/skipped values", () => {
  const brief = composeLaunchSwarmBrief({
    goal: "Automated podcast show-notes and clip generator",
    source: "Start blank",
    story: null,
    stage: "Nobody yet",
    direction: "   ",
    customer: "Solo founder",
    pricing: "Usage-based",
    payment: "USDC (crypto)",
    acquisition: "Founder social posts",
    rules: ["Never spend money without my approval", "Never post publicly without my approval"],
  })
  assert.ok(brief)
  assert.match(brief.context, /Solo founder/)
  assert.match(brief.context, /Usage-based/)
  assert.match(brief.context, /USDC \(crypto\)/)
  assert.match(brief.context, /Founder social posts/)
  assert.match(brief.context, /Never spend money without my approval/)
  assert.doesNotMatch(brief.context, /Origin:/i)
  assert.doesNotMatch(brief.context, /Direction:/i)
  assert.doesNotMatch(brief.context, /null|undefined/)

  const [scout, builder, growth, ops] = brief.assignments
  assert.match(scout.prompt, /Solo founder/)
  assert.match(builder.prompt, /Usage-based/)
  assert.match(builder.prompt, /USDC \(crypto\)/)
  assert.match(growth.prompt, /Founder social posts/)
  assert.match(ops.prompt, /Never spend money without my approval/)
})

test("composeLaunchSwarmBrief: enforces strict <1200 context and <=1500 prompt ceilings under worst-case inputs", () => {
  const huge = "x".repeat(600)
  const brief = composeLaunchSwarmBrief({
    goal: "A".repeat(400),
    source: huge,
    story: huge,
    stage: huge,
    direction: huge,
    customer: huge,
    pricing: huge,
    payment: huge,
    acquisition: huge,
    rules: Array.from({ length: 15 }, (_, i) => `Rule ${i + 1}: ${"guardrail ".repeat(30)}`),
  })
  assert.ok(brief)
  assert.ok(brief.goal.length <= 280)
  assert.ok(brief.context.length < 1200, `context was ${brief.context.length} chars`)
  for (const a of brief.assignments) {
    assert.ok(a.prompt.length <= 1500, `${a.agentKey} prompt was ${a.prompt.length} chars`)
  }
})

const toy = {
  goal: "Make a music toy",
  context: "Offline only",
  roster: [{ key: "builder", displayName: "Builder" }],
  chiefKey: "captain",
  assignments: [{ agentKey: "builder", prompt: "Deliver a playable HTML drum pad with keyboard controls." }],
  budgetCents: 1,
  maxBudgetCents: 20,
}

test("scoped toy proposal carries the goal and constraints to just one builder within one cent", () => {
  const p = swarm.composeScopedSwarmBrief(toy)
  assert.equal(p.budgetCents, 1)
  assert.equal(p.agentKey, "builder")
  assert.deepEqual(p.assignments.map(a => a.agentKey), ["builder"])
  for (const text of [toy.goal, toy.context, toy.assignments[0].prompt]) assert.ok(p.assignments[0].prompt.includes(text))
  assert.doesNotMatch(JSON.stringify(p), /launch|pricing|customer|acquisition|payment/i)
  assert.deepEqual(p.deliverables, [toy.assignments[0].prompt])
})

test("scoped teams reject invalid keys, jobs, limits and insufficient shares without substitution", () => {
  const keys = ["builder", "sound", "editor", "scout", "extra"]
  const roster = [...keys, "captain", "other"].map(key => ({ key, displayName: key, isChief: key === "other" }))
  const jobs = keys.map(agentKey => ({ agentKey, prompt: `Produce ${agentKey} notes.` }))
  const valid = { ...toy, budgetCents: 4, roster, assignments: jobs.slice(0, 4) }
  assert.deepEqual(swarm.composeScopedSwarmBrief(valid).assignments.map(a => a.agentKey), keys.slice(0, 4))
  for (const overrides of [
    { goal: " " }, { goal: "g".repeat(281) }, { roster: [] }, { context: 2 }, { maxBudgetCents: 3 },
    ...[0, 3, -1, 4.1, NaN, Infinity, 21, "4"].map(budgetCents => ({ budgetCents })),
    ...[[], jobs, null, [null], [jobs[0], jobs[0]], [jobs[0], { ...jobs[1], agentKey: "missing" }],
      ...["other", "captain", "unknown", ""].map(agentKey => [{ ...jobs[0], agentKey }]),
      ...[null, "  ", "x".repeat(1500)].map(prompt => [{ ...jobs[0], prompt }]),
    ].map(assignments => ({ assignments })),
  ]) assert.equal(swarm.composeScopedSwarmBrief({ ...valid, ...overrides }), null, JSON.stringify(overrides))
})

test("composeLaunchSwarmBrief: landing_sync builds 2-wave builder -> deal-flow DAG with default roster and extracts repo slug fallback", () => {
  const brief = composeLaunchSwarmBrief({
    goal: "Update the landing page for v0.4 release in BiscayneDev/dock",
    story: "Added x402 endpoints",
    customer: "AI engineering leads",
    pricing: "$49/mo USDC",
  })
  assert.ok(brief)
  assert.equal(brief.agentKey, "builder")
  assert.deepEqual(brief.riskFlags, [])
  assert.equal(brief.deliverables.length, 2)
  for (const d of brief.deliverables) {
    assert.ok(d.length < 120)
  }
  assert.equal(brief.assignments.length, 2)
  const [s1, s2] = brief.assignments
  assert.equal(s1.id, "s1")
  assert.equal(s1.agentKey, "builder")
  assert.equal(s1.dependsOn, undefined)
  assert.equal(s2.id, "s2")
  assert.equal(s2.agentKey, "deal-flow")
  assert.deepEqual(s2.dependsOn, ["s1"])
  assert.deepEqual(s2.landingBinding, {
    productRepo: "BiscayneDev/dock",
    landingRepo: "BiscayneDev/dock",
    targetPath: "public/landing.html",
    liveUrl: null,
  })
  assert.match(s1.prompt, /Release Capability & Drift Spec/)
  assert.match(s1.prompt, /BiscayneDev\/dock/)
  assert.match(s2.prompt, /render_html_preview/)
})

test("composeLaunchSwarmBrief: landing_sync resolves designer from roster when available", () => {
  const brief = composeLaunchSwarmBrief({
    goal: "Update the landing page for v0.4 release",
    roster: [
      { key: "chief", displayName: "Chief", isChief: true },
      { key: "builder", displayName: "Builder", isChief: false },
      { key: "designer", displayName: "Designer", isChief: false },
      { key: "deal-flow", displayName: "Deal Flow", isChief: false },
    ],
  })
  assert.ok(brief)
  assert.deepEqual(brief.assignments.map((a) => a.agentKey), ["builder", "designer"])
  assert.equal(brief.assignments[1].landingBinding, undefined)
})

test("composeLaunchSwarmBrief: explicit landingBinding forces 2-wave landing sync even on generic goal", () => {
  const binding = {
    productRepo: "AcmeCorp/api",
    landingRepo: "AcmeCorp/web",
    targetPath: "app/landing/page.tsx",
    liveUrl: "https://acme.example.com/",
  }
  const brief = composeLaunchSwarmBrief({
    goal: "Refresh copy after shipping v2",
    landingBinding: binding,
    roster: [
      { key: "builder", displayName: "Builder" },
      { key: "frontend", displayName: "Frontend" },
    ],
  })
  assert.ok(brief)
  assert.deepEqual(brief.assignments.map((a) => a.agentKey), ["builder", "frontend"])
  assert.deepEqual(brief.assignments.map((a) => a.id), ["s1", "s2"])
  assert.deepEqual(brief.assignments[1].dependsOn, ["s1"])
  assert.deepEqual(brief.assignments[1].landingBinding, binding)
  assert.match(brief.assignments[0].prompt, /AcmeCorp\/api/)
  assert.match(brief.assignments[0].prompt, /AcmeCorp\/web:app\/landing\/page\.tsx/)
  assert.match(brief.assignments[1].prompt, /AcmeCorp\/web:app\/landing\/page\.tsx/)
})
