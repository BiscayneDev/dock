import test from "node:test"
import assert from "node:assert/strict"
import { canFollowRun, pendingDecisionId, reasonText, runReason, runStatusText } from "../lib/work-run-receipt.ts"
import { EMPTY_DELIVERABLE_ERROR, NO_PROPOSAL_ERROR } from "../lib/run-output-pure.ts"

const scope={runId:"11111111-1111-1111-1111-111111111111",workspaceId:"workspace",ownerId:"owner"}
const decision="22222222-2222-2222-2222-222222222222"
const now=Date.parse("2026-01-01T12:00:00Z")
const row={id:decision,requested_by_run:scope.runId,workspace_id:scope.workspaceId,owner_id:scope.ownerId,status:"pending",expires_at:null}

test("only active persisted states follow, terminal and unknown stop",()=>{
  for(const s of ["queued","leased","running","awaiting_approval"])assert.equal(canFollowRun(s),true)
  for(const s of ["succeeded","failed","cancelled","pending_review",null])assert.equal(canFollowRun(s),false)
  assert.match(runStatusText("leased"),/may have started/)
  assert.match(runStatusText("failed"),/Check prior actions/)
  assert.match(runStatusText("cancelled"),/not been undone/)
})

test("reason categories never return raw details or claim queued work has not happened",()=>{
  assert.equal(runReason({status:"queued",attempts:2,error:"private"}),"prior_attempt")
  assert.match(reasonText("prior_attempt"),/earlier work/)
  assert.equal(runReason({status:"failed",attempts:1,error:"HTTP 429 secret-bearing upstream text"}),"rate_limit")
  assert.equal(runReason({status:"failed",attempts:1,error:EMPTY_DELIVERABLE_ERROR}),"empty_deliverable")
  assert.equal(runReason({status:"failed",attempts:1,error:NO_PROPOSAL_ERROR}),"no_pr_staged")
  assert.equal(runReason({status:"failed",attempts:1,error:"arbitrary sensitive detail"}),null)
  assert.equal(runReason({status:"running",attempts:1,error:"timeout"}),null)
  assert.equal(reasonText("private content"),null)
  assert.equal(reasonText("__proto__"),null)
})

test("only one exact pending decision is linked; malformed, expired, foreign or multiple stay unresolved",()=>{
  assert.equal(pendingDecisionId([row],scope,now),decision)
  assert.equal(pendingDecisionId([{...row,expires_at:"2026-01-01T12:00:01Z"}],scope,now),decision)
  for(const invalid of [
    null,[],[row,row],[{...row,status:"snoozed"}],[{...row,owner_id:"other"}],
    [{...row,workspace_id:"other"}],[{...row,requested_by_run:"other"}],
    [{...row,expires_at:"2026-01-01T12:00:00Z"}],[{...row,expires_at:"bad"}],[{...row,id:"bad"}],
  ])assert.equal(pendingDecisionId(invalid,scope,now),null)
})
