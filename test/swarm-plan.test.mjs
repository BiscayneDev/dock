// Swarm planning: goal → specialist set. Deterministic, no model call.
// Run: node --test test/swarm-plan.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { ARCHETYPE_LABEL, planSwarm } from "../lib/swarm-plan.ts"

const keys = (goal) => planSwarm(goal).keys

test("empty goal falls back to the full venture sweep", () => {
  assert.deepEqual(keys(""), ["scout", "builder", "deal-flow", "baron"])
  assert.equal(planSwarm("   ").archetype, "venture")
})

test("a bugfix is one builder — no market, growth or economics work", () => {
  const plan = planSwarm("Fix the crash in the billing webhook")
  assert.equal(plan.archetype, "fix")
  assert.deepEqual(plan.keys, ["builder"])
  assert.match(plan.rationale, /defect/i)
})

test("a launch runs the full set even when it also says app", () => {
  const plan = planSwarm("Launch a booking app for independent barbers")
  assert.equal(plan.archetype, "launch")
  assert.deepEqual(plan.keys, ["scout", "builder", "deal-flow", "baron"])
})

test("pricing questions go to economics, not a build spec", () => {
  const plan = planSwarm("Set pricing, margins and a spend cap for the pro tier")
  assert.equal(plan.archetype, "ops")
  assert.deepEqual(plan.keys, ["baron", "scout"])
})

test("distribution goals go to growth, not the full sweep", () => {
  const plan = planSwarm("Find the first 10 customers for a design tool")
  assert.equal(plan.archetype, "growth")
  assert.deepEqual(plan.keys, ["deal-flow", "scout"])
})

test("research outranks a single pricing mention by signal count", () => {
  const plan = planSwarm("Research competitors and their pricing for AI notetakers")
  assert.equal(plan.archetype, "research")
  assert.deepEqual(plan.keys, ["scout", "baron"])
})

test("build goals get build + market check + economics", () => {
  const plan = planSwarm("Build an API for scheduled invoice reminders")
  assert.equal(plan.archetype, "build")
  assert.deepEqual(plan.keys, ["builder", "scout", "baron"])
})

test("word boundaries: 'prefix' is not a fix, 'shipping' is not a build", () => {
  assert.equal(planSwarm("Choose a prefix for the namespace").archetype, "venture")
  assert.equal(planSwarm("Review the shipping label printer").archetype, "venture")
})

test("every archetype has a user-facing label", () => {
  for (const value of Object.values(ARCHETYPE_LABEL)) assert.ok(value.length > 0)
})

test("waves: scout runs first, the rest run after it", () => {
  assert.deepEqual(planSwarm("Research competitors and their pricing for AI notetakers").waves, [
    ["scout"],
    ["baron"],
  ])
  assert.deepEqual(planSwarm("Launch a booking app for independent barbers").waves, [
    ["scout"],
    ["builder", "deal-flow", "baron"],
  ])
  assert.deepEqual(planSwarm("").waves, [["scout"], ["builder", "deal-flow", "baron"]])
})

test("waves: no scout means a single parallel wave", () => {
  assert.deepEqual(planSwarm("Fix the crash in the billing webhook").waves, [["builder"]])
})

test("landing_sync plans 2-wave builder -> deal-flow DAG with Landing Sync label", () => {
  assert.equal(ARCHETYPE_LABEL.landing_sync, "Landing Sync")
  const plan = planSwarm("Update the landing page for v0.4 release")
  assert.equal(plan.archetype, "landing_sync")
  assert.deepEqual(plan.keys, ["builder", "deal-flow"])
  assert.deepEqual(plan.waves, [["builder"], ["deal-flow"]])
  assert.match(plan.rationale, /product-to-landing sync/i)

  for (const prompt of [
    "Sync landing copy with shipped features",
    "Refresh our marketing site after yesterday's ship",
    "Run a homepage sync for the new CLI",
    "Draft the release page for v1.2",
  ]) {
    const p = planSwarm(prompt)
    assert.equal(p.archetype, "landing_sync", `expected landing_sync for: ${prompt}`)
    assert.deepEqual(p.waves, [["builder"], ["deal-flow"]])
  }
})
