import assert from "node:assert/strict"
import test from "node:test"
import {
  buildIdeaWorkshopPrompt,
  buildPlaybookSwarmGoal,
  buildVenturePlaybook,
  emptyPlaybookState,
  parsePlaybookStateFromMemory,
  serializePlaybookStateToMemory,
} from "../lib/venture-playbook.ts"

test("buildVenturePlaybook starts a fresh venture in Idea stage recommending idea-workshop", () => {
  const pb = buildVenturePlaybook({
    projectId: "proj-1",
    name: "AI native law firm",
    goal: "AI native law firm for early stage crypto startups",
    profile: {
      goal: "AI native law firm for early stage crypto startups",
      customer: "Early stage crypto founders",
    },
  })

  assert.equal(pb.currentStageId, "idea")
  assert.equal(pb.recommendedTaskId, "idea-workshop")
  assert.equal(pb.completedCount, 0)
  assert.equal(pb.totalCount, 12)
  assert.equal(pb.stages.length, 4)
  assert.equal(pb.stages[0].status, "active")
  assert.equal(pb.stages[1].status, "upcoming")
})

test("persisted state round-trips through memory serialization and advances stages", () => {
  const state = {
    ...emptyPlaybookState(),
    companyName: "LexChain",
    tagline: "AI-native crypto counsel on demand",
    icp: "Pre-seed & seed crypto founders raising SAFEs or token warrants",
    offer: "Fixed-fee $1,500 token-warrant + entity launch sprint in 48 hours",
    pricing: "$1,500 flat USDC",
    completedTaskIds: ["idea-workshop", "market-teardown", "offer-and-pricing"],
    taskBriefIds: {
      "market-teardown": "brief-123",
    },
  }

  const raw = serializePlaybookStateToMemory(state)
  const parsed = parsePlaybookStateFromMemory(raw)

  assert.equal(parsed.companyName, "LexChain")
  assert.equal(parsed.icp, state.icp)
  assert.equal(parsed.taskBriefIds["market-teardown"], "brief-123")

  const pb = buildVenturePlaybook({
    projectId: "proj-1",
    name: "AI native law firm",
    goal: "AI native law firm for early stage crypto startups",
    profile: { goal: "AI native law firm for early stage crypto startups" },
    savedState: parsed,
    briefs: [
      {
        id: "brief-123",
        goal: "Competitor teardown",
        state: "succeeded",
        projectId: "proj-1",
      },
    ],
  })

  assert.equal(pb.name, "LexChain")
  assert.equal(pb.stages[0].status, "done")
  assert.equal(pb.stages[0].completedCount, 3)
  assert.equal(pb.currentStageId, "identity")
  assert.equal(pb.recommendedTaskId, "brand-and-domain") // company-name auto-completed
})

test("in-progress linked brief marks agent task as in_progress with Review draft CTA", () => {
  const pb = buildVenturePlaybook({
    projectId: "proj-1",
    name: "LexChain",
    goal: "AI native law firm for early stage crypto startups",
    profile: { goal: "AI native law firm for early stage crypto startups" },
    savedState: {
      ...emptyPlaybookState(),
      taskBriefIds: { "market-teardown": "brief-draft" },
    },
    briefs: [
      {
        id: "brief-draft",
        goal: "Competitor teardown",
        state: "proposed",
        projectId: "proj-1",
      },
    ],
  })

  const task = pb.stages[0].tasks.find((t) => t.id === "market-teardown")
  assert.equal(task?.status, "in_progress")
  assert.equal(task?.ctaLabel, "Review draft")
  assert.equal(task?.linkedBriefId, "brief-draft")
})

test("buildIdeaWorkshopPrompt and buildPlaybookSwarmGoal incorporate venture context", () => {
  const prompt = buildIdeaWorkshopPrompt({
    name: "LexChain",
    goal: "AI native law firm for early stage crypto startups",
    profile: {
      goal: "AI native law firm for early stage crypto startups",
      customer: "Crypto founders",
      pricing: "Subscription",
    },
  })
  assert.match(prompt, /LexChain/)
  assert.match(prompt, /Crypto founders/)
  assert.match(prompt, /3 pointed questions/)

  const goal = buildPlaybookSwarmGoal("landing-page", {
    name: "LexChain",
    goal: "AI native law firm for early stage crypto startups",
    profile: { goal: "AI native law firm for early stage crypto startups" },
  })
  assert.match(goal, /render_html_preview/)
  assert.match(goal, /LexChain/)
})
