// Swarm DAG ordering: dependency waves for specialist assignments.
// Run: node --test test/swarm-dag.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { dependsOnKeys, topoWaves } from "../lib/swarm-dag.ts"

const ids = (waves) => waves.map((wave) => wave.map((node) => node.id))

test("linear chain: one node per wave in dependency order", () => {
  const { waves, errors } = topoWaves([
    { id: "a", agentKey: "scout" },
    { id: "b", agentKey: "builder", dependsOn: ["a"] },
    { id: "c", agentKey: "baron", dependsOn: ["b"] },
  ])
  assert.deepEqual(errors, [])
  assert.deepEqual(ids(waves), [["a"], ["b"], ["c"]])
  assert.deepEqual(waves[1][0].index, 1)
})

test("diamond: fan-out then fan-in, index preserved", () => {
  const { waves, errors } = topoWaves([
    { id: "root", agentKey: "scout" },
    { id: "left", agentKey: "builder", dependsOn: ["root"] },
    { id: "right", agentKey: "deal-flow", dependsOn: ["root"] },
    { id: "join", agentKey: "baron", dependsOn: ["left", "right"] },
  ])
  assert.deepEqual(errors, [])
  assert.deepEqual(ids(waves), [["root"], ["left", "right"], ["join"]])
  assert.deepEqual(waves[2][0].index, 3)
})

test("parallel roots: independent nodes share wave 1", () => {
  const { waves, errors } = topoWaves([
    { id: "a", agentKey: "scout" },
    { id: "b", agentKey: "baron" },
    { id: "c", agentKey: "builder", dependsOn: ["a"] },
  ])
  assert.deepEqual(errors, [])
  assert.deepEqual(ids(waves), [["a", "b"], ["c"]])
})

test("missing ids are generated s1..sn in list order", () => {
  const { waves, errors } = topoWaves([{ agentKey: "scout" }, { agentKey: "builder" }])
  assert.deepEqual(errors, [])
  assert.deepEqual(ids(waves), [["s1", "s2"]])
})

test("unknown dependency id fails closed", () => {
  const { errors } = topoWaves([{ id: "a", agentKey: "builder", dependsOn: ["ghost"] }])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /unknown dependency "ghost"/)
})

test("cycle fails closed and names the remaining nodes", () => {
  const { errors } = topoWaves([
    { id: "a", agentKey: "scout", dependsOn: ["b"] },
    { id: "b", agentKey: "builder", dependsOn: ["a"] },
  ])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /cycle detected/)
  assert.match(errors[0], /a/)
  assert.match(errors[0], /b/)
})

test("duplicate ids are rejected", () => {
  const { errors } = topoWaves([
    { id: "a", agentKey: "scout" },
    { id: "a", agentKey: "builder" },
  ])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /duplicate assignment id "a"/)
})

test("dependsOnKeys resolves upstream ids to agent keys and skips unknown ids", () => {
  const keys = dependsOnKeys([
    { id: "a", agentKey: "scout" },
    { id: "b", agentKey: "builder", dependsOn: ["a", "ghost"] },
  ])
  assert.deepEqual(keys, { a: [], b: ["scout"] })
})
