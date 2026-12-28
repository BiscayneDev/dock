// Local PostgREST, real task queue, brief projection and artifact read. Each
// HTTP write commits independently, including the writes preceding a fault.
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { registerHooks } from "node:module"
import { prepare, owner, workspace, peer, other, projects } from "./chief-fixture.mjs"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { turnKey } from "../../lib/chief-turn.ts"
import { priorTurns } from "../../lib/chief-history.ts"
import { fence } from "../../lib/artifact-thread.ts"

const stubs = {
  "@/lib/tenancy": "export const sessionClient=null, currentUser=null, resolveUserWorkspace=null",
  "@/lib/inference": "export const resolveModelRef=null",
  "./factory/pilot": "export const pilotContext=null, writePilot=null",
  "@/lib/connector-events": "export const connectorApprovalParked=null, connectorRunFinished=null",
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url:"data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit:true }
    if (id.startsWith("@/")) return next(new URL("../../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
const { recordRunOutcome, repairRunOutcomes } = await import("../../lib/briefs-store.ts")
const { load } = await import("../../lib/artifact-store.ts")

test("specialist result survives interrupted and concurrent writes in the originating thread", { skip: !process.env.POSTGREST_BIN }, async t => {
  const root = mkdtempSync("/tmp/chief-result-")
  const pg = await cluster(root, t)
  const { db, session } = await startPostgrest(pg, t, async d => {
    await prepare(d)
    await d.query(readFileSync(new URL("../../db/pilots/specialist-v1.sql",import.meta.url),"utf8"))
    await d.query("insert into workspace_members(workspace_id,user_id,role) select id,owner_id,'owner' from workspaces on conflict do nothing; grant select on workspace_members to service_role")
    await d.query(`
      grant select on projects to service_role;
      grant select,insert,update on task_runs,task_run_events,conversations,messages,project_briefs,ledger_entries to service_role;
      create function interrupt() returns trigger language plpgsql as $$begin raise exception 'interrupted'; end$$;
    `)
  })
  t.after(() => rmSync(root, {recursive:true, force:true}))
  const worker = () => session("service_role", owner)
  const reader = (userId = owner, workspaceId = workspace) => ({
    userId, workspaceId, supabase:session("authenticated", userId),
  })
  const project = projects[0], origin = randomUUID(), central = randomUUID()
  await db.query(`insert into conversations(id,workspace_id,owner_id,project_id,title) values
    ($1,$3,$4,$5,'Partnerships'), ($2,$3,$4,$5,'Fir follow-up')`, [central,origin,workspace,owner,project])
  const html = "<!doctype html><html><body>Unsent Fir follow-up" + " detail".repeat(500) + "</body></html>"
  const output = "Draft for review.\n\n" + fence({ title:"Fir follow-up", html })
  async function linked(status = "succeeded", text = output, wrongId = false) {
    const briefId = randomUUID()
    const id = wrongId ? randomUUID() : turnKey("request", "brief-approval-v1", workspace, owner, briefId)
    await db.query(`insert into task_runs(id,workspace_id,owner_id,project_id,agent_key,status,payload,spent_cents,output,error,finished_at,actor_kind,acting_as,specialist_fence,budget_cents)
      values ($1,$2,$3,$4,'growth',$5,$6,7,$7,$8,now(),'owner',$3,$9,50)`, [id,workspace,owner,project,status,
      {briefId,conversationId:origin,specialistReceipt:1,mode:"build",dependsOnRunIds:[]}, text, status==="succeeded" ? null : "stopped",briefId])
    await db.query(`insert into project_briefs(id,workspace_id,owner_id,project_id,conversation_id,run_id,state,goal,decided_at,assignments,specialist_fence)
      values ($1,$2,$3,$4,$5,$6,'running','Draft follow-up',now(),'[{"agentKey":"growth"}]',$6)`, [briefId,workspace,owner,project,origin,id])
    await db.query("insert into task_run_events(run_id,kind,data) values ($1,'queued','{}')",[id])
    const callback = { id, workspaceId:workspace, ownerId:owner, projectId:project, agentKey:"growth", spentCents:999 }
    return { id, briefId, replay: (override={}) => recordRunOutcome(worker(), {...callback,...override}, briefId,
      "failed", { error:"stale callback", output:"never trust this" }) }
  }
  const receipts = async ({id,briefId}) => (await db.query(`
    select state,output_summary,
      (select jsonb_agg(l) from ledger_entries l where run_id=$1) as ledger,
      (select jsonb_agg(m) from messages m where meta->>'runId'=$1::uuid::text) as messages,
      (select jsonb_agg(kind order by kind) from task_run_events where run_id=$1 and kind<>'queued') as events
    from project_briefs where id=$2`, [id,briefId])).rows[0]

  const run = await linked()
  for (const override of [{workspaceId:other}, {ownerId:peer}, {projectId:projects[1]}, {agentKey:"other"}])
    await run.replay(override)
  assert.equal((await receipts(run)).events, null)

  // First lose the message after spend was recorded. Then lose settlement
  // after the full message and delivery event have both committed.
  await db.query("create trigger fault before insert on messages for each row execute function interrupt()")
  await run.replay()
  const partial = await receipts(run)
  assert.equal(partial.state,"running")
  assert.equal(partial.ledger?.[0].cost_cents,7)
  assert.equal(partial.messages,null)
  await db.query(`drop trigger fault on messages;
    create trigger fault before update on project_briefs for each row execute function interrupt()`)
  assert.equal(await repairRunOutcomes(worker()),0)
  const persisted = await receipts(run)
  assert.equal(persisted.messages?.length,1)
  assert.equal(persisted.state,"running")
  assert.equal(persisted.events.length,2)
  await db.query("drop trigger fault on project_briefs")
  const races = await Promise.all([repairRunOutcomes(worker()),repairRunOutcomes(worker())])
  assert.equal(races[0]+races[1],1)
  await run.replay()
  const done = await receipts(run)
  assert.deepEqual(done,{...persisted,state:"succeeded",output_summary:"Fir follow-up"})
  assert.equal(done.ledger.length,1)
  assert.equal(done.ledger[0].kind,"run_succeeded")
  const [saved] = done.messages
  assert.equal(saved.conversation_id,origin)
  assert.equal(saved.content,output)
  assert.equal(saved.role,"assistant")
  const read = (id,projectId) => priorTurns([saved],{turns:20,chars:12000},
    {ctx:reader(),thread:{owned:true,id,projectId}})
  const included = await read(origin,project)
  assert.deepEqual(included.teamMessages,[saved.id])
  assert.match(included.history[0].content,/Specialist report from growth/)
  assert.ok(included.history[0].content.endsWith(output))
  assert.deepEqual((await read(central,project)).history,[])
  assert.deepEqual((await read(origin,projects[1])).history,[])
  assert.equal(saved.meta.status,"succeeded")
  assert.equal(saved.meta.spentCents,7)
  assert.equal(saved.meta.artifactVersion,1)
  const id = saved.meta.artifactId
  const result = await load(reader(),id)
  assert.equal(result.conversation,origin)
  assert.equal(result.project,project)
  assert.equal(result.artifact.html,html)
  assert.equal(await load(reader(peer),id),null)
  assert.equal(await load(reader(owner,other),id),null)

  for (const status of ["failed","cancelled"]) {
    const stopped = await linked(status)
    await Promise.all([stopped.replay(), stopped.replay()])
    const receipt = await receipts(stopped)
    assert.equal(receipt.state,"failed")
    assert.equal(receipt.messages.length,1)
    assert.equal(receipt.messages[0].meta.status,status)
    assert.equal(receipt.messages[0].meta.artifactId,undefined)
    assert.equal(receipt.messages[0].content,"The run stopped: stopped")
    assert.equal(receipt.ledger.length,1)
    assert.equal(receipt.events.length,1)
  }
  // An unrelated legacy-format row claiming this brief cannot settle the
  // current specialist run via the older swarm synthesis path.
  const stray = randomUUID()
  await db.query(`insert into task_runs(id,workspace_id,owner_id,project_id,agent_key,status,payload,finished_at)
    values ($1,$2,$3,$4,'growth','succeeded',$5,now())`, [stray,workspace,owner,project,{briefId:run.briefId}])
  await run.replay({id:stray})
  assert.equal((await receipts({id:stray,briefId:run.briefId})).messages,null)
  const ambiguous = await linked("succeeded",output+"\n"+output)
  await ambiguous.replay()
  assert.equal((await receipts(ambiguous)).messages[0].meta.artifactId,undefined)
  const pending = await linked("running")
  await pending.replay()
  assert.equal((await receipts(pending)).events,null)
  await db.query(`update task_runs set lease_owner='lost',lease_until=now()-interval '1 minute',
    attempts=max_attempts,finished_at=null where id=$1`, [pending.id])
  const recovery = await worker().rpc("claim_task_run",{p_worker:"fresh",p_lease_seconds:60})
  assert.equal(recovery.error,null)
  assert.equal(await repairRunOutcomes(worker()),1)
  const expired = await receipts(pending)
  assert.equal(expired.state,"failed")
  assert.ok(expired.events.includes("lease_expired"))
  assert.equal(expired.messages[0].content,"The run stopped: lease expired")
  assert.equal(expired.messages[0].meta.artifactId,undefined)
  const wrong = await linked("succeeded",output,true)
  await wrong.replay()
  assert.equal(await repairRunOutcomes(worker()),0)
  assert.equal((await receipts(wrong)).events,null)
  const moved = await linked()
  await assert.rejects(db.query("update conversations set project_id=$1 where id=$2",[projects[1],origin]),/active specialist/)
  await db.query("update project_briefs set project_id=$1 where id=$2",[projects[1],moved.briefId])
  await moved.replay()
  assert.equal(await repairRunOutcomes(worker()),0)
  assert.equal((await receipts(moved)).messages,null)
  assert.equal((await db.query("select count(*) from messages where conversation_id=$1",[central])).rows[0].count,"0")
})
