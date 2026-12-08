// Workspace skills store pure helpers (migration 0028).
// Run: node --test test/workspace-skills-store.test.mjs   (Node 23.6+ strips TypeScript types natively)
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  assignmentsFromSkills,
  externalSkillsFromSkills,
  isMissingWorkspaceSkillsTableError,
  isSkillKind,
  isValidSkillName,
  skillFromRow,
  skillRowValues,
  skillsFromRows,
} from "../lib/workspace-skills-store.ts"

const WS = "11111111-1111-4111-8111-111111111111"

test("skillRowValues: stamps workspace, kind and updated_at", () => {
  const values = skillRowValues(WS, { name: "github", kind: "external", data: { description: "PRs" } })
  assert.equal(values.workspace_id, WS)
  assert.equal(values.name, "github")
  assert.equal(values.kind, "external")
  assert.deepEqual(values.data, { description: "PRs" })
  assert.match(values.updated_at, /^\d{4}-\d{2}-\d{2}T/)
})

test("skillRowValues: rejects a missing workspace, bad names, bad kinds and non-object data", () => {
  assert.throws(() => skillRowValues("", { name: "x", kind: "external", data: {} }))
  assert.throws(() => skillRowValues(WS, { name: "", kind: "external", data: {} }))
  assert.throws(() => skillRowValues(WS, { name: "   ", kind: "external", data: {} }))
  assert.throws(() => skillRowValues(WS, { name: "x".repeat(121), kind: "external", data: {} }))
  assert.throws(() => skillRowValues(WS, { name: "x", kind: "other", data: {} }))
  assert.throws(() => skillRowValues(WS, { name: "x", kind: "external", data: [] }))
})

test("isValidSkillName: 1..120 chars, non-blank", () => {
  assert.equal(isValidSkillName("a"), true)
  assert.equal(isValidSkillName("x".repeat(120)), true)
  assert.equal(isValidSkillName("x".repeat(121)), false)
  assert.equal(isValidSkillName(" "), false)
  assert.equal(isValidSkillName(""), false)
  assert.equal(isValidSkillName(null), false)
})

test("isSkillKind: only external and assignment", () => {
  assert.equal(isSkillKind("external"), true)
  assert.equal(isSkillKind("assignment"), true)
  assert.equal(isSkillKind("other"), false)
  assert.equal(isSkillKind(undefined), false)
})

test("skillFromRow: reads name/kind/data and tolerates a missing updated_at", () => {
  assert.deepEqual(skillFromRow({ name: "github", kind: "external", data: { description: "PRs" } }), {
    name: "github",
    kind: "external",
    data: { description: "PRs" },
    updatedAt: undefined,
  })
  assert.deepEqual(
    skillFromRow({ name: "vic", kind: "assignment", data: { skills: ["a"] }, updated_at: "2026-01-01T00:00:00Z" }),
    { name: "vic", kind: "assignment", data: { skills: ["a"] }, updatedAt: "2026-01-01T00:00:00Z" },
  )
})

test("skillFromRow: rejects malformed rows", () => {
  assert.equal(skillFromRow(null), null)
  assert.equal(skillFromRow({ kind: "external", data: {} }), null)
  assert.equal(skillFromRow({ name: "x", kind: "nope", data: {} }), null)
  assert.equal(skillFromRow({ name: "x", kind: "external", data: null }), null)
  assert.equal(skillFromRow({ name: "x", kind: "external", data: [1] }), null)
})

test("skillsFromRows: keeps valid rows, drops malformed ones, preserves order", () => {
  const rows = [
    { name: "b", kind: "external", data: { description: "B" } },
    { name: "bad", kind: "nope", data: {} },
    { name: "a", kind: "external", data: { description: "A" } },
  ]
  assert.deepEqual(skillsFromRows(rows).map((s) => s.name), ["b", "a"])
  assert.deepEqual(skillsFromRows(null), [])
})

test("assignmentsFromSkills: kind='assignment' rows become agent -> string[]", () => {
  const skills = [
    { name: "vic", kind: "assignment", data: { skills: ["github", 7, "xurl"] } },
    { name: "scout", kind: "assignment", data: {} },
    { name: "github", kind: "external", data: { description: "PRs" } },
    { name: "builder", kind: "assignment", data: { skills: "nope" } },
  ]
  assert.deepEqual(assignmentsFromSkills(skills), {
    vic: ["github", "xurl"],
    scout: [],
    builder: [],
  })
})

test("externalSkillsFromSkills: kind='external' rows carry their name into data", () => {
  const skills = [
    { name: "github", kind: "external", data: { description: "PRs", tags: ["git"] } },
    { name: "vic", kind: "assignment", data: { skills: [] } },
  ]
  assert.deepEqual(externalSkillsFromSkills(skills), [
    { description: "PRs", tags: ["git"], name: "github" },
  ])
})

test("isMissingWorkspaceSkillsTableError: 42P01 / PGRST205 / message", () => {
  assert.equal(isMissingWorkspaceSkillsTableError({ code: "42P01" }), true)
  assert.equal(isMissingWorkspaceSkillsTableError({ code: "PGRST205" }), true)
  assert.equal(isMissingWorkspaceSkillsTableError({ message: 'relation "public.workspace_skills" does not exist' }), true)
  assert.equal(isMissingWorkspaceSkillsTableError({ message: "permission denied" }), false)
  assert.equal(isMissingWorkspaceSkillsTableError(null), false)
})
