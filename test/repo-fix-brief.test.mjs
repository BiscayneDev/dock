// Run: node --test test/repo-fix-brief.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { composeLaunchSwarmBrief, extractFilePaths, extractRepoSlug } from "../lib/launch-swarm.ts"

const GOAL = "Customers on phones say the Work page looks broken: fix the empty Revenue rail card that wraps to 3 lines at 390px in BiscayneDev/dock and open a PR."
const STORY = "Repo BiscayneDev/dock. File components/work/VenturePnlStrip.tsx. Must keep tests green. No merge."

test("repo slug is found; file paths are not mistaken for repos", () => {
  assert.equal(extractRepoSlug(GOAL), "BiscayneDev/dock")
  assert.equal(extractRepoSlug("edit components/work/VenturePnlStrip.tsx please"), null)
  assert.equal(extractRepoSlug("no repo here"), null)
  assert.deepEqual(extractFilePaths(STORY), ["components/work/VenturePnlStrip.tsx"])
})

test("a repo fix becomes one builder that must stage a PR, with no venture boilerplate", () => {
  const b = composeLaunchSwarmBrief({ goal: GOAL, story: STORY, budgetCents: 100, roster: [] })
  assert.equal(b.assignments.length, 1)
  const a = b.assignments[0]
  assert.equal(a.agentKey, "builder")
  assert.equal(a.requiresProposal, true)
  assert.match(a.prompt, /propose_github_pr/)
  assert.match(a.prompt, /components\/work\/VenturePnlStrip\.tsx/)
  assert.doesNotMatch(a.prompt, /USDC|Pricing:|MVP|checkout/i)
  assert.match(b.deliverables[0], /Draft PR staged in BiscayneDev\/dock/)
})

test("non-repo goals keep the existing plan", () => {
  const b = composeLaunchSwarmBrief({ goal: "Launch a paid newsletter for indie founders", budgetCents: 200, roster: [] })
  assert.ok(b.assignments.every((a) => !a.requiresProposal))
  assert.ok(b.assignments.length >= 1)
})
