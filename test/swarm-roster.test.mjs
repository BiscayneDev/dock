import test from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_SWARM_SPECIALISTS,
  deriveMonogram,
  mapAgentRowToData,
  missingSpecialistsToSeed,
  slugifyRuntimeKey,
  validateSubagentInput,
} from "../lib/swarm-roster.ts"

test("DEFAULT_SWARM_SPECIALISTS defines the exact 4 specialist roles and monograms", () => {
  assert.equal(DEFAULT_SWARM_SPECIALISTS.length, 4)
  assert.deepEqual(
    DEFAULT_SWARM_SPECIALISTS.map((s) => ({
      runtimeAgent: s.runtimeAgent,
      displayName: s.displayName,
      monogram: s.monogram,
      budget: s.budget,
    })),
    [
      { runtimeAgent: "scout", displayName: "Researcher", monogram: "RS", budget: 25 },
      { runtimeAgent: "builder", displayName: "Builder", monogram: "BD", budget: 50 },
      { runtimeAgent: "deal-flow", displayName: "Growth", monogram: "GR", budget: 25 },
      { runtimeAgent: "baron", displayName: "Operations", monogram: "OP", budget: 20 },
    ],
  )
})

test("missingSpecialistsToSeed (!force) only seeds when chief_of_staff exists and 0 subagents exist", () => {
  // No chief yet (pre-onboarding): do not seed
  assert.deepEqual(missingSpecialistsToSeed([], false), [])

  // Chief exists and 0 subagents: seed all 4
  const seeded = missingSpecialistsToSeed(
    [{ kind: "chief_of_staff", display_name: "Atlas", runtime_agent: "chief" }],
    false,
  )
  assert.equal(seeded.length, 4)
  assert.deepEqual(
    seeded.map((s) => s.runtime_agent),
    ["scout", "builder", "deal-flow", "baron"],
  )
  assert.equal(seeded[0].kind, "subagent")
  assert.equal(seeded[0].display_name, "Researcher")
  assert.deepEqual(seeded[0].config, {
    budget: 25,
    tags: ["research", "web", "intel"],
    monogram: "RS",
  })

  // Chief + 1 existing subagent: !force returns empty so user deletions stick
  const afterPartialDelete = missingSpecialistsToSeed(
    [
      { kind: "chief_of_staff", display_name: "Atlas", runtime_agent: "chief" },
      { kind: "subagent", display_name: "Custom Legal", runtime_agent: "custom-legal" },
    ],
    false,
  )
  assert.deepEqual(afterPartialDelete, [])
})

test("missingSpecialistsToSeed (force=true) restores only missing default runtime_agent keys", () => {
  const existing = [
    { kind: "chief_of_staff", display_name: "Atlas", runtime_agent: "chief" },
    { kind: "subagent", display_name: "Researcher", runtime_agent: "scout" },
    { kind: "subagent", display_name: "Legal Counsel", runtime_agent: "legal-counsel" },
  ]
  const missing = missingSpecialistsToSeed(existing, true)
  assert.deepEqual(
    missing.map((s) => s.runtime_agent),
    ["builder", "deal-flow", "baron"],
  )
})

test("missingSpecialistsToSeed resolves case-insensitive display_name collisions with Chief or existing agents", () => {
  const seededWhenChiefIsResearcher = missingSpecialistsToSeed(
    [{ kind: "chief_of_staff", display_name: "researcher", runtime_agent: "chief" }],
    false,
  )
  const scout = seededWhenChiefIsResearcher.find((s) => s.runtime_agent === "scout")
  assert.ok(scout)
  assert.notEqual(scout.display_name.toLowerCase(), "researcher")
  assert.equal(scout.display_name, "Research")
  assert.ok(scout.display_name.length <= 24)

  // Also test collision when "Research" is ALSO taken in force mode
  const forceSeeded = missingSpecialistsToSeed(
    [
      { kind: "chief_of_staff", display_name: "Researcher", runtime_agent: "chief" },
      { kind: "subagent", display_name: "Research", runtime_agent: "custom-research" },
    ],
    true,
  )
  const scout2 = forceSeeded.find((s) => s.runtime_agent === "scout")
  assert.ok(scout2)
  assert.equal(scout2.display_name, "Market Research")
  assert.ok(scout2.display_name.length <= 24)

  for (const chiefName of ["Builder", "Growth", "Operations"]) {
    const seeded = missingSpecialistsToSeed(
      [{ kind: "chief_of_staff", display_name: chiefName, runtime_agent: "chief" }],
      false,
    )
    assert.equal(seeded.length, 4)
    for (const row of seeded) {
      assert.notEqual(row.display_name.toLowerCase(), chiefName.toLowerCase())
      assert.ok(row.display_name.length >= 2 && row.display_name.length <= 24)
    }
  }
})

test("slugifyRuntimeKey produces 2..32 char slugs, avoids reserved keys, and deduplicates with -2, -3", () => {
  assert.equal(slugifyRuntimeKey("Custom Legal", new Set()), "custom-legal")
  assert.equal(
    slugifyRuntimeKey("Custom Legal", new Set(["custom-legal"])),
    "custom-legal-2",
  )
  assert.equal(
    slugifyRuntimeKey("Custom Legal", new Set(["custom-legal", "custom-legal-2"])),
    "custom-legal-3",
  )

  // Reserved names never produce "unassigned", "system", or "dock"
  for (const reserved of ["unassigned", "system", "dock", "SYSTEM", "Dock"]) {
    const slug = slugifyRuntimeKey(reserved, new Set())
    assert.ok(!["unassigned", "system", "dock"].includes(slug))
    assert.ok(slug.length >= 2 && slug.length <= 32)
    assert.match(slug, /^[a-z0-9-]+$/)
  }

  // Long names stay <= 32 chars even when deduplicated
  const longName = "International Regulatory Compliance Specialist"
  const firstLong = slugifyRuntimeKey(longName, new Set())
  assert.ok(firstLong.length >= 2 && firstLong.length <= 32)
  const secondLong = slugifyRuntimeKey(longName, new Set([firstLong]))
  assert.ok(secondLong.length >= 2 && secondLong.length <= 32)
  assert.ok(secondLong.endsWith("-2"))
})

test("validateSubagentInput enforces public.agents constraints and budget/role/persona bounds", () => {
  const valid = validateSubagentInput({
    name: "Legal Counsel",
    role: "Contracts & compliance",
    description: "Draft and review commercial agreements.",
    budget: 40,
    tags: ["legal", "contracts", "legal"],
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.value.displayName, "Legal Counsel")
    assert.equal(valid.value.role, "Contracts & compliance")
    assert.equal(valid.value.persona, "Draft and review commercial agreements.")
    assert.equal(valid.value.budget, 40)
    assert.deepEqual(valid.value.tags, ["legal", "contracts"])
  }

  // Invalid display_name cases
  assert.equal(validateSubagentInput({ name: "A" }).ok, false) // < 2 chars
  assert.equal(validateSubagentInput({ name: "123 Agent" }).ok, false) // starts with digit
  assert.equal(validateSubagentInput({ name: "A".repeat(25) }).ok, false) // > 24 chars
  assert.equal(validateSubagentInput({ name: "system" }).ok, false) // reserved
  assert.equal(validateSubagentInput({ name: "Dock" }).ok, false) // reserved

  // Role > 120 chars
  assert.equal(
    validateSubagentInput({ name: "Analyst", role: "x".repeat(121) }).ok,
    false,
  )

  // Description > 4000 chars
  assert.equal(
    validateSubagentInput({ name: "Analyst", description: "x".repeat(4001) }).ok,
    false,
  )

  // Budget < 0 or > 100000
  assert.equal(validateSubagentInput({ name: "Analyst", budget: -1 }).ok, false)
  assert.equal(validateSubagentInput({ name: "Analyst", budget: 100_001 }).ok, false)
  assert.equal(validateSubagentInput({ name: "Analyst", budget: 0 }).ok, true)
  assert.equal(validateSubagentInput({ name: "Analyst", budget: 100_000 }).ok, true)

  // Clearing budget with null or empty string yields undefined budget
  const clearedBudget = validateSubagentInput({
    name: "Analyst",
    budget: null,
    tags: "finance, modeling, finance",
  })
  assert.equal(clearedBudget.ok, true)
  if (clearedBudget.ok) {
    assert.equal(clearedBudget.value.budget, undefined)
    assert.deepEqual(clearedBudget.value.tags, ["finance", "modeling"])
  }
})

test("mapAgentRowToData maps Chief and subagents with zero emojis and compatibility ids", () => {
  const chief = mapAgentRowToData({
    id: "11111111-1111-1111-1111-111111111111",
    kind: "chief_of_staff",
    display_name: "Atlas",
    role: "Chief of Staff",
    persona: "Coordinates your venture.",
    runtime_agent: "chief-key",
    config: { budget: 75 },
  })
  assert.equal(chief.id, "chief-key")
  assert.equal(chief.dbId, "11111111-1111-1111-1111-111111111111")
  assert.equal(chief.name, "Atlas")
  assert.equal(chief.monogram, "CS")
  assert.equal(chief.emoji, "")
  assert.equal(chief.accent, "#ededef")
  assert.equal(chief.isChief, true)
  assert.equal(chief.budget, 75)

  const sub = mapAgentRowToData({
    id: "22222222-2222-2222-2222-222222222222",
    kind: "subagent",
    display_name: "Researcher",
    role: "Market & competitor intelligence",
    persona: "Research competitors.",
    runtime_agent: "scout",
    config: { budget: 25, tags: ["research", "web"] },
  })
  assert.equal(sub.id, "scout")
  assert.equal(sub.dbId, "22222222-2222-2222-2222-222222222222")
  assert.equal(sub.monogram, "RS")
  assert.equal(sub.emoji, "")
  assert.equal(sub.isChief, false)
  assert.deepEqual(sub.tags, ["research", "web"])

  assert.equal(
    deriveMonogram({
      kind: "subagent",
      display_name: "Legal Counsel",
      runtime_agent: "legal-counsel",
    }),
    "LC",
  )
})
