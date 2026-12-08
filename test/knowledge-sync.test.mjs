// Strategy + code knowledge specs: doc ids, frontmatter shape, body sections.
// Run: node --test test/knowledge-sync.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildStrategyDocSpec } from "../lib/strategy-knowledge.ts"
import { buildPullRequestDocSpec, buildRepoOverviewSpec } from "../lib/code-knowledge.ts"

const NOW = "2026-12-07T12:00:00.000Z"

test("strategy doc reconciles profile, rules, goals and decided briefs into one living doc", () => {
  const spec = buildStrategyDocSpec(
    {
      building: "Dock",
      mainGoal: "Make the best harness for agent teams",
      profile: { customer: "Solo founders", stage: "Private beta", payment: "USDC" },
      rules: ["Never spend without approval", "Never post publicly"],
      goals: [{ title: "First 10 customers", status: "active", priority: "high" }],
      briefs: [{ goal: "Launch on Product Hunt", state: "succeeded", summary: "12 signups", decidedAt: "2026-12-01T00:00:00Z" }],
    },
    NOW,
  )
  assert.equal(spec.docId, "strategy/current")
  assert.equal(spec.frontmatter.type, "domain")
  assert.ok(String(spec.frontmatter.title).startsWith("Strategy: Dock"))
  assert.match(spec.body, /## Framing/)
  assert.match(spec.body, /Never spend without approval/)
  assert.match(spec.body, /First 10 customers/)
  assert.match(spec.body, /Launch on Product Hunt/)
  assert.match(spec.body, /Solo founders/)
  assert.deepEqual(spec.frontmatter.verified, [])
})

test("strategy doc is honest when the workspace has no answers yet", () => {
  const spec = buildStrategyDocSpec({ building: "", mainGoal: "", rules: [] }, NOW)
  assert.match(spec.body, /No venture profile answers yet/)
  assert.match(spec.body, /No explicit rules/)
  assert.match(spec.body, /No goals recorded/)
})

test("repo overview doc carries layout, manifest and README", () => {
  const spec = buildRepoOverviewSpec(
    {
      repo: "BiscayneDev/dock",
      description: "Agent harness",
      defaultBranch: "main",
      readme: "# Dock\n\nThe harness.",
      manifest: { name: "dock", version: "0.1.0", scripts: ["dev", "build"], dependencyCount: 26 },
      topLevelDirs: ["app", "lib"],
    },
    NOW,
  )
  assert.equal(spec.docId, "repo/overview")
  assert.match(spec.body, /dock@0\.1\.0/)
  assert.match(spec.body, /`app\/`/)
  assert.match(spec.body, /The harness/)
  assert.equal(spec.frontmatter.sources[0].resource, "github:BiscayneDev/dock")
})

test("pull request doc records intent, size and files", () => {
  const spec = buildPullRequestDocSpec(
    {
      repo: "BiscayneDev/dock",
      number: 42,
      title: "Persist tasks in Supabase",
      body: "Moves tasks out of JSON.",
      author: "halsey",
      mergedAt: "2026-12-06T10:00:00Z",
      baseBranch: "main",
      url: "https://github.com/BiscayneDev/dock/pull/42",
      files: [
        { path: "lib/tasks-store.ts", additions: 120, deletions: 30, status: "modified" },
        { path: "db/migrations/0023_tasks.sql", additions: 40, deletions: 0, status: "added" },
      ],
    },
    NOW,
  )
  assert.equal(spec.docId, "repo/pr-42")
  assert.match(spec.body, /Persist tasks in Supabase/)
  assert.match(spec.body, /\+160 \/ −30/)
  assert.equal(spec.frontmatter.sources[0].author, "github:halsey")
  assert.equal(spec.frontmatter.sources[0].resource, "github:BiscayneDev/dock#pull/42")
})
