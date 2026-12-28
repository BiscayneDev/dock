import { draftFixture } from "./github-draft-fixture.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as github from "../lib/github-proposals.ts"

const scenario = "test/pinpoint-reply.mjs"
const script = [
  "// @pinpoint checkReply",
  "// @sources lib/a.ts lib/b.ts",
  "import assert from 'node:assert/strict'",
  "import { checkReply } from '../lib/a.ts'",
  "assert.equal(checkReply('example'), true, 'PINPOINT_REGRESSION')",
].join("\n")
const source = { path:"lib/a.ts", content:"export function checkReply(text) { return !!text }" }
const proposal = {
  kind:"pr", title:"Fix the reply validator", repo:"team/app", branchName:"dock/reply",
  body:"Fix a regression in reply handling.", baseBranch:"main", baseSha:"a".repeat(40), baseRepoId:71,
  files:[source,{path:scenario,content:script}],
}
const base = "a".repeat(40)
const fix = "b".repeat(40)
const expected = { scenario, fn:"checkReply", sources:["lib/a.ts","lib/b.ts"], summary:"Builder regression check for checkReply" }

test("markers are deterministic, single, and reference at least one approved implementation", () => {
  assert.deepEqual(github.pinpointScenario(proposal),expected)
  for (const content of [
    script.replace("checkReply","bad-fn"), script.replace("lib/a.ts","lib/x.ts"),
    script.replace("lib/b.ts","../lib/b.ts"), script.replace("lib/b.ts","node_modules/b.ts"),
    script.replace("lib/b.ts","lib/a.ts"), script.replace("lib/b.ts",scenario),
    script.replace("PINPOINT_REGRESSION","wrong"), script.replace("node:assert/strict","other"),
    script+"\n// @sources lib/a.ts", script+"\n// @pinpoint other",
  ]) {
    assert.equal(github.pinpointScenario({...proposal,files:[source,{path:scenario,content}]}),null)
  }
  assert.equal(github.pinpointScenario({...proposal,files:[...proposal.files,{path:"test/pinpoint-alt.mjs",content:script}]}),null)
  assert.equal(github.pinpointScenario({kind:"issue"}),null)
})

// Run the real server adapter with only its database event sink substituted.
async function record(executed, agent_key="builder") {
  const events = []
  const source = readFileSync(new URL("../lib/github-proposals-server.ts",import.meta.url),"utf8")
  const { outputText } = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
  const exports = {}
  const deps = {...github, addEvent:async (_,id,kind,data) => events.push({id,kind,data})}
  runInNewContext(outputText,{exports,require:()=>deps,console})
  const admin = {
    from(name){assert.equal(name,"task_runs");return this},
    select(){return this},
    eq(key,id){assert.equal(key,"id");assert.equal(id,"run");return this},
    maybeSingle(){return {data:{agent_key}}},
  }
  await exports.recordExecutedGithubArtifact({admin,runId:"run",decisionId:"decision",executed})
  return JSON.parse(JSON.stringify(events))
}

test("the approved branch uses the exact parent and commit recorded for Builder verification", async () => {
  const sent = []
  const executed = await github.executeApprovedGithubProposal(proposal,{
    token:"fixture",fetchImpl:draftFixture(proposal, "", [], sent),
  })
  assert.equal(sent[0].tree.find(f=>f.path===scenario).content,script)
  assert.deepEqual(sent[1].parents,[base])
  assert.equal(sent[2].sha,fix)
  assert.equal(sent[3].draft,true)
  const events = await record(executed)
  assert.equal(events[0].kind,"github_executed")
  assert.equal(events[0].data.base,base)
  assert.equal(events[0].data.fix,fix)
  assert.deepEqual(events[1],{id:"run",kind:"pinpoint_request",data:{
    ...expected,repo:"team/app",base,fix,decisionId:"decision",
  }})
  assert.equal((await record(executed,"researcher")).length,1)
  assert.equal((await record({...executed,kind:"issue"})).length,1)
  assert.deepEqual((await record({...executed,pinpoint:null}))[1],{
    id:"run",kind:"pinpoint_unverified",data:{reason:"missing_scenario"},
  })
  assert.equal((await record({...executed,fix:base}))[1].kind,"pinpoint_unverified")
})

test("source-only test drafts resolve TypeScript without rewriting ambiguous imports", () => {
  const draft = script.replace("import assert from 'node:assert/strict'", 'import { strict as assert } from "node:assert"')
    .replace("../lib/a.ts", "../lib/a.js")
  const fixed = github.pinpointDraft(draft)
  assert.ok(fixed.includes("node:assert/strict"))
  assert.ok(fixed.includes("../lib/a.ts"))
  assert.equal(github.pinpointDraft(draft.replace("../lib/a.js", "../lib/a")), fixed)
  assert.equal(github.pinpointDraft(fixed),fixed)
  assert.ok(github.pinpointDraft(draft.replace("lib/b.ts","lib/a.js")).includes("../lib/a.js"))
  const other = draft.replace("@pinpoint","other")
  assert.equal(github.pinpointDraft(other),other)
})

// Exercise the real web handler and proposal executor with an isolated pending decision.
test("Inbox PATCH never reopens a claim on uncertain GitHub or artifact persistence", async () => {
  const decisions = await import("../lib/decisions.ts")
  const source = readFileSync(new URL("../app/api/decisions/[id]/route.ts",import.meta.url),"utf8")
  const { outputText } = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
  const artifactHash = github.computeGithubProposalHash(proposal)
  for (const fault of ["lost-ref", "missing", "persist"]) {
    const calls = []
    const row = { id:"decision", ownerId:"owner", workspaceId:"workspace", requestedByRun:"run",
      artifactRef:github.formatGithubArtifactRef(proposal), artifactHash, status:"pending", kind:"approval" }
    const deps = {
      ...decisions, ...github, NextResponse:Response, isUuid:()=>true,
      assistantContext:()=>({ userId:"owner", workspaceId:"workspace", role:"owner" }),
      getDecision:()=>({...row}), adminClient:()=>({}), decideCriticGate:()=>({kind:"allow"}),
      loadRunCritiqueForApproval:()=>({}), isCommerceProposalArtifactRef:()=>false,
      findGithubProposalForDecision:()=>({proposal,currentHash:artifactHash}),
      claimPendingDecisionRow:(_,claim)=>{
        assert.equal(claim.expectedHash, artifactHash)
        row.status = claim.nextStatus
        return true
      },
      rollbackDecisionRowToPending:()=>{row.status="pending"},
      resolveWorkspaceGithubRuntimeConfig:()=>({token:"fixture"}),
      executeApprovedGithubProposal:(p,opts)=>github.executeApprovedGithubProposal(p,{
        ...opts,fetchImpl:draftFixture(p,fault==="persist"?"":fault,calls),
      }),
      recordExecutedGithubArtifact:()=>{throw Error("artifact store unavailable")},
    }
    const exports = {}
    runInNewContext(outputText,{exports,require:()=>deps,process:{env:{}}})
    const approve = () => exports.PATCH({json:()=>({verdict:"approve",artifactHash})},{params:{id:row.id}})
    const response = await approve()
    assert.equal(response.status,409)
    assert.equal((await response.json()).code,"github_outcome_unknown")
    assert.equal(row.status,"approved")
    assert.equal((await approve()).status,409)
    assert.equal(calls.filter(c=>c==="POST /git/refs").length,1)
    assert.equal(calls.filter(c=>c==="POST /pulls").length,fault==="lost-ref"?0:1)
  }
})
