// Exercise the real Tinker route, queue, PK contention and PostgREST.
// The fixture substitutes authentication; tinker-scope.test covers that boundary.
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { setupTinker } from "./specialist-fixture.mjs"

test("one Tinker approval queues one bound job; its receipt never dispatches",async t=>{
  const {api,db,ctx,fx}=await setupTinker(t)
  const input={prompt:"Make a quote calculator",budgetCents:30}
  const scope="a".repeat(64), approvalId=randomUUID()
  const post=(action,changes={})=>api.tinker(new Request("http://127.0.0.1/tinker/runs",{
    method:"POST",body:JSON.stringify({action,input,scope,approvalId,...changes}),
  }))
  const count=async table=>(await db.query("select count(*)::int as n from "+table)).rows[0].n
  assert.equal((await post("receipt")).status,409)
  assert.equal((await post("receipt",{approvalId:undefined})).status,400)
  for(const id of ["",null,[approvalId],approvalId+"x"]){
    assert.equal((await post("build",{approvalId:id})).status,400)
  }
  assert.equal(await count("task_runs"),0)

  const pair=await Promise.all([post("build"),post("build")])
  assert.deepEqual(pair.map(r=>r.status),[202,202])
  const job=await pair[0].json()
  assert.deepEqual(await pair[1].json(),job)
  const receipt=await post("receipt")
  assert.equal(receipt.status,200)
  assert.deepEqual(await receipt.json(),job)
  assert.equal(job.status,"queued")
  assert.equal(job.agentKey,"builder")
  assert.equal(JSON.stringify(job).includes(input.prompt),false)
  for(const change of [{scope:"b".repeat(64)},{input:{...input,prompt:"Build a new site"}},{input:{...input,budgetCents:40}}]){
    assert.equal((await post("receipt",change)).status,409)
    assert.equal((await post("build",change)).status,409)
  }
  for(const key of ["userId","workspaceId"]){
    const original=ctx[key]
    ctx[key]=randomUUID()
    assert.equal((await post("receipt")).status,409)
    ctx[key]=original
  }
  assert.equal(await count("task_runs"),1)
  assert.equal(await count("task_run_events"),1)
  assert.equal(fx.calls,0)

  // Another approval for identical content is intentional, not a replay.
  const next=await post("build",{approvalId:randomUUID()})
  assert.equal(next.status,202)
  assert.notEqual((await next.json()).runId,job.runId)
  const {runs}=await (await post("list",{runId:job.runId})).json()
  assert.deepEqual(runs.map(run=>run.id),[job.runId])
  await db.query("update task_runs set status='failed' where id=$1",[job.runId])
  for(const action of ["build","receipt"]){
    assert.deepEqual(await (await post(action)).json(),{...job,status:"failed"})
  }
  assert.equal(await count("task_runs"),2)
  assert.equal(await count("task_run_events"),2)
})
