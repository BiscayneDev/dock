import {test} from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {priorTurns} from "../lib/chief-history.ts"

const limits = {turns:20,chars:12000}
const briefId=randomUUID()
const row=(role,content,meta={})=>({id:randomUUID(),role,content,meta,agent:"growth"})
const report=row("agent","Tuesday works",{kind:"result",briefId,runId:randomUUID()})
function scope(owned=true){
  const thread={owned,id:randomUUID(),projectId:randomUUID()}
  const filters={}
  const query={
    select(){return this},eq(k,v){filters[k]=v;return this},
    in(k,v){assert.deepEqual(v,[briefId]);return this},
    data:[{id:briefId}],
  }
  const ctx={workspaceId:randomUUID(),userId:randomUUID(),supabase:{from(table){
    assert.equal(table,"project_briefs")
    return query
  }}}
  return {ctx,thread,query,filters}
}

test("Chief sees scoped parallel reports and synthesis as reference, never a user command",async()=>{
  const owner=scope()
  const summary=row("agent","Both teams agree",{kind:"swarm_synthesis",briefId})
  const turns=[row("user","Plan"),report,row("agent","hidden"),row("agent","wrong",{...report.meta,projectId:randomUUID()}),summary]
  const {history,teamMessages}=await priorTurns(turns,limits,owner)
  assert.deepEqual(owner.filters,{owner_id:owner.ctx.userId,workspace_id:owner.ctx.workspaceId,
    conversation_id:owner.thread.id,project_id:owner.thread.projectId})
  assert.deepEqual(history.map(t=>t.role),["user","assistant","assistant"])
  assert.deepEqual(teamMessages,[report.id,summary.id])
  assert.match(history[1].content,/Reference only.*\nTuesday works/)
  assert.match(history[2].content,/Team synthesis/)
  assert.doesNotMatch(JSON.stringify(history),/hidden|wrong/)
  for(const other of [undefined,scope(false)])assert.deepEqual((await priorTurns(turns,limits,other)).history,[history[0]])
  owner.query.data=[]
  assert.deepEqual((await priorTurns(turns,limits,owner)).history,[history[0]])
  owner.query.error=true
  await assert.rejects(priorTurns(turns,limits,owner),/team context/)
})

test("oversized answer keeps the previous request and both ends without splitting Unicode or exceeding budget",async()=>{
  const long=row("assistant","start"+"🌊".repeat(13000)+"end")
  const batch=[row("user","Keep Tuesday"),report,long]
  const {history,teamMessages,shortened}=await priorTurns(batch,limits,scope())
  assert.equal(shortened,true)
  assert.equal(history[0].content,"Keep Tuesday")
  assert.deepEqual(teamMessages,[report.id])
  assert.match(history.at(-1).content,/^start.*\n.*omitted.*\n.*end$/)
  assert.ok(history.at(-1).content.isWellFormed())
  assert.ok(history.reduce((n,m)=>n+m.content.length,0)<=limits.chars)
  assert.deepEqual((await priorTurns(batch,{...limits,turns:1},scope())).teamMessages,[])
  assert.equal((await priorTurns(batch,{turns:400,chars:150000},scope())).history.at(-1).content,long.content)
})

test("assistant results and synthesis require team scope while ordinary answers remain ordinary",async()=>{
  const reply=row("assistant","Ordinary")
  const delivered=row("assistant","Saved HTML",report.meta)
  const synthesis=row("assistant","Summary",{kind:"swarm_synthesis",briefId})
  const batch=[reply,delivered,synthesis,row("assistant","Missing run",{kind:"result",briefId}),
    row("assistant","Broken brief",{kind:"swarm_synthesis",briefId:"malformed"})]
  const owner=scope()
  const context=await priorTurns(batch,limits,owner)
  assert.deepEqual(context.teamMessages,[delivered.id,synthesis.id])
  assert.equal(context.history.length,3)
  assert.match(context.history[1].content,/Reference only/)
  owner.query.data=[]
  for(const auth of [undefined,scope(false),owner]) {
    assert.deepEqual((await priorTurns(batch,limits,auth)).history,[{role:"assistant",content:"Ordinary"}])
  }
})
