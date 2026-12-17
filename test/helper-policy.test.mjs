import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { canAdmitHelper } from "../lib/helper-policy.ts"

const scope = { workspaceId: "w", projectId: "p" }
const parent = Object.freeze({
  ...scope, active: true, approved: true, mode: "build", depth: 0, helpersAllowed: true,
  nowMs: 100, deadlineMs: 101, remainingCents: 1,
  activeHelpers: 1, maxActive: 2, totalHelpers: 2, maxTotal: 3,
  tools: Object.freeze(["read", "grep", "write"]),
})
const request = Object.freeze({ ...scope, budgetCents: 1, tools: Object.freeze(["read", "grep"]) })

test("last cent and last open slots are eligible without reserving them", () => {
  assert.equal(canAdmitHelper(parent, request), true)
  assert.equal(canAdmitHelper(parent, request), true)
})

test("only explicitly enabled, approved active root builds in the same scope qualify", () => {
  assert.equal(canAdmitHelper(null, request), false)
  assert.equal(canAdmitHelper(parent, null), false)
  for (const change of [
    { active: false }, { approved: false }, { mode: "plan" }, { mode: "explore" },
    { depth: 1 }, { depth: -1 }, { helpersAllowed: undefined }, { helpersAllowed: "true" },
    { deadlineMs: 100 }, { deadlineMs: 99 }, { deadlineMs: Infinity }, { nowMs: -1 },
  ]) assert.equal(canAdmitHelper({ ...parent, ...change }, request), false, JSON.stringify(change))
  for (const key of ["workspaceId", "projectId"]) {
    assert.equal(canAdmitHelper(parent, { ...request, [key]: "other" }), false)
    for (const value of [undefined, " ", 1]) {
      assert.equal(canAdmitHelper({ ...parent, [key]: value }, { ...request, [key]: value }), false)
    }
  }
})

test("rejects exhausted or malformed net cents, counts and limits", () => {
  for (const change of [
    { remainingCents: 0 }, { activeHelpers: 2 }, { totalHelpers: 3 }, { totalHelpers: 0 },
    { maxActive: 0 }, { maxTotal: 0 },
  ]) assert.equal(canAdmitHelper({ ...parent, ...change }, request), false, JSON.stringify(change))
  const malformed = [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2", undefined, null]
  for (const key of ["remainingCents", "activeHelpers", "totalHelpers", "maxActive", "maxTotal"]) {
    for (const value of malformed) {
      assert.equal(canAdmitHelper({ ...parent, [key]: value }, request), false, `${key}: ${value}`)
    }
  }
  for (const budgetCents of [0, 2, ...malformed]) {
    assert.equal(canAdmitHelper(parent, { ...request, budgetCents }), false, String(budgetCents))
  }
})

test("every requested tool must be both read-only and granted by the parent", () => {
  for (const tool of ["glob", "write", "edit", "bash", "create_usdc_paylink", "propose_github_pr",
    "stage_swarm_brief", "delegate_helper", "spawn_helper", "unknown"]) {
    const tools = ["read", tool]
    const grants = tool === "glob" ? parent.tools : tools
    assert.equal(canAdmitHelper({ ...parent, tools: grants }, { ...request, tools }), false, tool)
  }
  for (const tools of [null, "read", [], ["read", null], Array(1)]) {
    assert.equal(canAdmitHelper(parent, { ...request, tools }), false)
    assert.equal(canAdmitHelper({ ...parent, tools }, request), false)
  }
})

test("no runtime admission or helper tools before atomic queue race tests", () => {
  for (const file of ["worker", "worker-tools", "tool-permissions", "chief-chat-tools"]) {
    const source = readFileSync(new URL(`../lib/${file}.ts`, import.meta.url), "utf8")
    assert.doesNotMatch(source, /helper-policy|delegate_helper|spawn_helper/, file)
  }
})
