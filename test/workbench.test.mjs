import test from "node:test"
import assert from "node:assert/strict"
import {canAutoStageArrival,workbenchPhase,workbenchProgress,workbenchRows} from "../lib/workbench.ts"

const brief=(id,state,runs=[],projectName="Dock")=>({id,goal:"Task "+id,projectName,state,assignments:[{},{}],runs:runs.map(status=>({status}))})
test("all 15 fetched briefs remain selectable, including the seventh and older",()=>{
  const briefs=Array.from({length:15},(_,i)=>brief(String(i+1),"succeeded",["succeeded","succeeded"]))
  assert.equal(workbenchRows(briefs,"all","").length,15)
  assert.equal(workbenchRows(briefs,"all","Task 15")[0].id,"15")
  assert.deepEqual(briefs.map(b=>b.id),Array.from({length:15},(_,i)=>String(i+1)))
})
test("proposals and approval waits precede active and completed; selected work is not rewritten",()=>{
  const briefs=[brief("new","succeeded"),brief("run","running",["running"]),brief("review","running",["awaiting_approval"]),brief("proposal","proposed"),brief("fail","failed")]
  assert.deepEqual(workbenchRows(briefs,"all","").map(b=>b.id),["review","proposal","run","fail","new"])
  assert.deepEqual(workbenchRows(briefs,"attention","").map(b=>b.id),["review","proposal","fail"])
  assert.deepEqual(workbenchRows(briefs,"active","").map(b=>b.id),["run"])
  assert.deepEqual(workbenchRows(briefs,"finished","").map(b=>b.id),["new"])
})
test("truthful progress and search across projects without inventing runs",()=>{
  assert.equal(workbenchProgress(brief("new","proposed")),"2 specialists")
  assert.equal(workbenchProgress(brief("run","running",["succeeded","queued"])),"1/2 recorded complete")
  assert.equal(workbenchPhase(brief("queue","running",["queued"])).label,"Queued")
  assert.equal(workbenchRows([brief("1","running",[],"Dinghy")],"all","dinghy TASK").length,1)
  assert.equal(workbenchRows([brief("1","running",[],"Dinghy")],"all","Dock").length,0)
})

test("cancelled briefs remain searchable and appear only in completed history",()=>{
  const cancelled=brief("cancelled","cancelled")
  const proposed=brief("pending","proposed")
  assert.equal(workbenchPhase(cancelled).label,"Cancelled")
  assert.deepEqual(workbenchRows([proposed,cancelled],"finished","cancelled").map(b=>b.id),["cancelled"])
  assert.deepEqual(workbenchRows([proposed,cancelled],"all","").map(b=>b.id),["pending","cancelled"])
})
test("onboarding may stage only from the newest accepted empty scope, never a superseded read",()=>{
  assert.equal(canAutoStageArrival(null,2,null),false)
  assert.equal(canAutoStageArrival({seq:1,briefs:[]},2,null),false)
  assert.equal(canAutoStageArrival({seq:2,briefs:[{state:"proposed",projectId:"p"}]},2,"p"),false)
  assert.equal(canAutoStageArrival({seq:2,briefs:[{state:"cancelled",projectId:"p"}]},2,"p"),true)
  assert.equal(canAutoStageArrival({seq:2,briefs:[]},2,null),true)
})
