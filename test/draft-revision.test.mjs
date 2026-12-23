import {test} from "node:test"
import assert from "node:assert/strict"
import {revisionBrief, revisionReason} from "../lib/draft-revision.ts"
import {planVerdict} from "../lib/decisions.ts"
const draft={repo:"org/repo",files:[{path:"src/Home.tsx"}],title:"Weekly feedback",body:"Ask once",baseBranch:"main"}
test("No owner note needed, review and goal go to one approval-gated Builder",()=>{
  const reason=revisionReason("")
  const plan=planVerdict({verdict:"request_changes",reason})
  assert.equal(plan.status,"changes_requested")
  const brief=revisionBrief(draft,{p0:["Repeated asks"],p1:["Thank voters"]},"Ask weekly",reason,"123")
  assert.equal(brief.assignments.length,1)
  assert.equal(brief.budgetCents,40)
  const [a]=brief.assignments
  assert.equal(a.requiresProposal,true)
  assert.equal(a.agentKey,"builder")
  for(const s of ["Repeated asks","Thank voters","Ask weekly","org/repo","src/Home.tsx","Never merge"])assert.ok(a.prompt.includes(s))
})
test("Optional guidance extends the task, even without a critique",()=>{
  const b=revisionBrief(draft,null,"Ask weekly",revisionReason("Make it quiet"),"123")
  assert.match(b.assignments[0].prompt,/Make it quiet/)
  assert.match(b.assignments[0].prompt,/Independently check/)
})
test("Revision prioritizes staging and preserves weekly review corrections",()=>{
  const p=revisionBrief(draft,{p0:["Week calculation"],p1:[]},"Ask once per week",revisionReason(),"123").assignments[0].prompt
  assert.match(p,/Stage by step 3/)
  assert.match(p,/7 days/)
  assert.match(p,/Week calculation/)
})
