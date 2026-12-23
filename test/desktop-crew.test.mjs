import test from "node:test"
import assert from "node:assert/strict"
import { planCrew, runCrew } from "../lib/desktop-crew.ts"
import { LAUNCH_SPECIALIST_KEYS } from "../lib/launch-swarm.ts"

test("Dock chooses a scoped roster or the full launch team without model calls", () => {
  const goal = "Fix a checkout bug"
  const scoped = planCrew({ goal })
  assert.deepEqual(
    scoped.assignments.map((a) => a.agentKey),
    ["builder"],
  )
  assert.deepEqual(scoped.riskFlags, ["spends_money"])
  assert.match(scoped.assignments[0].prompt, /regression test/)
  const full = planCrew({ goal, full: true })
  assert.deepEqual(
    full.assignments.map((a) => a.agentKey),
    LAUNCH_SPECIALIST_KEYS,
  )
  assert.deepEqual(
    full.assignments.map((a) => a.dependsOn),
    [[], ["s1"], ["s1"], ["s1"]],
  )
  assert.throws(() => planCrew({ goal: " " }), /Enter a goal/)
})

test("specialists receive only upstream notes, then Chief synthesizes a fifth response", async () => {
  const plan = planCrew({
    goal: "Review pricing",
    context: "Surf school",
    full: true,
  })
  const prompts = [],
    events = []
  const receipt = await runCrew(
    plan,
    async (p) => {
      prompts.push(p)
      return "Response " + prompts.length
    },
    (e) => events.push(e),
  )
  assert.equal(prompts.length, 5)
  for (const p of prompts.slice(1, 4)) {
    assert.match(p, /Researcher notes: Response 1/)
    assert.doesNotMatch(p, /Response [234]/)
  }
  for (const p of prompts) assert.match(p, /Surf school/)
  for (let n = 1; n <= 4; n++) assert.ok(prompts[4].includes("Response " + n))
  assert.equal(receipt.summary, "Response 5")
  assert.equal(receipt.runs.length, 4)
  assert.equal(receipt.spentCents, 0)
  assert.deepEqual(
    events.map((e) => e.role + " " + e.status),
    ["Researcher", "Builder", "Growth", "Operations", "Chief"].flatMap((r) => [
      r + " running",
      r + " succeeded",
    ]),
  )
})

test("production landing page dependencies survive out-of-order assignments", async () => {
  const plan = planCrew({ goal: "Update a landing page" })
  plan.assignments.reverse()
  const receipt = await runCrew(plan, async () => "Proposed copy")
  assert.deepEqual(
    receipt.runs.map((r) => r.role),
    ["Builder", "Growth"],
  )
  plan.assignments[0].dependsOn = ["missing"]
  await assert.rejects(
    runCrew(plan, async () => assert.fail()),
    /dependencies/,
  )
})

test("abort, empty results and model failure cannot become a successful receipt", async () => {
  const plan = planCrew({ goal: "Fix a bug" })
  const controller = new AbortController()
  const events = []
  await assert.rejects(
    runCrew(
      plan,
      async () => {
        controller.abort()
        return "Too late"
      },
      (e) => events.push(e),
      controller.signal,
    ),
    { name: "AbortError" },
  )
  assert.equal(events.length, 1)
  await assert.rejects(
    runCrew(plan, async () => "  "),
    /Builder returned an empty response/,
  )
  let calls = 0
  await assert.rejects(
    runCrew(plan, async () => {
      if (++calls === 2) throw new Error("Chief failed")
      return "A fix"
    }),
    /Chief failed/,
  )
})

test("weekly decisions rank exactly the selected projects and reject invalid or missing rows", async () => {
  const plan = planCrew({
    goal: "Compare priorities this week",
    projects: ["Dock", "Dinghy"],
    full: true,
  })
  const valid = {
    P1: { score: 3, action: "Review later" },
    P2: { score: 9, action: "Check the queue" },
  }
  const run = (rows) =>
    runCrew(plan, async (_, count) =>
      count ? JSON.stringify(rows) : "A short finding",
    )
  assert.equal(
    (await run(valid)).summary,
    "1. Dinghy — Check the queue\n2. Dock — Review later",
  )
  await assert.rejects(
    run({ P1: valid.P1, Researcher: valid.P2 }),
    /Missing project/,
  )
  await assert.rejects(run({ P1: valid.P1 }), /Incomplete/)
})
