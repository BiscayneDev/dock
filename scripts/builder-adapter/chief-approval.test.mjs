import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { registerHooks } from "node:module"
import { prepare, owner, workspace, peer, other, projects } from "./chief-fixture.mjs"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"

// Exercise the route and real queue. Intercept both post-response callbacks before
// they can call the worker or sync knowledge. No external provider or API keys.
const fixture = globalThis.approvalFixture = { scheduled: 0 }
const stubs = {
  "next/server": "export const after = () => { globalThis.approvalFixture.scheduled++ }, NextResponse = Response",
  "@/lib/assistant-store": "export const assistantContext=async()=>globalThis.approvalFixture.ctx, isUuid=id=>!!id",
  "@/lib/tenancy": "export const adminClient=()=>globalThis.approvalFixture.admin",
  "@/lib/brief-runner": "export const executeApprovedBrief=null",
  "@/lib/knowledge-sync-server": "export const syncWorkspaceKnowledge=null",
  "@/lib/inference": "export const resolveModelRef=()=> 'fixture:test'",
  "./factory/pilot": "export const pilotContext=null, writePilot=null",
  "@/lib/connector-events": "export const connectorApprovalParked=null, connectorRunFinished=null",
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/")) return next(new URL("../../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
const { GET } = await import("../../app/api/briefs/[id]/route.ts")
const { POST } = await import("../../app/api/briefs/[id]/approve/route.ts")
const approve = id => POST(new Request("https://dock.invalid/api/briefs/" + id + "/approve", {method:"POST"}), {params:Promise.resolve({id})})

test("single specialist approval is recoverable across PostgREST writes", { skip: !process.env.POSTGREST_BIN }, async t => {
  const directory = mkdtempSync("/tmp/chief-approval-")
  const pg = await cluster(directory, t)
  const { db, session } = await startPostgrest(pg, t, async d => {
    await prepare(d)
    await d.query(readFileSync(new URL("../../db/pilots/specialist-v1.sql",import.meta.url),"utf8"))
    await d.query("insert into workspace_members(workspace_id,user_id,role) select id,owner_id,'owner' from workspaces on conflict do nothing; grant select on workspace_members to service_role")
    const members = readFileSync(new URL("../../db/migrations/0022_workspace_members.sql", import.meta.url), "utf8")
    await d.query(members.slice(members.indexOf("-- task_runs"), members.indexOf("-- devices", members.indexOf("-- task_runs"))))
    await d.query(members.slice(members.indexOf("-- task_run_events:"), members.indexOf("-- messages:")))
    await d.query(`
      alter table projects add monthly_spend_cap_cents integer;
      grant insert,update on task_runs to authenticated;
      grant select,insert on task_run_events to service_role;
      grant select,insert,update on ledger_entries,task_runs,messages,conversations,project_briefs,projects to service_role;
      create function refuse() returns trigger language plpgsql as $$begin raise exception 'interrupted'; end$$;
      create trigger no_stamp before update of payload on task_runs for each row execute function refuse();
    `)
  })
  t.after(() => rmSync(directory, {recursive:true, force:true}))
  fixture.admin = session("service_role",owner)
  const reconnect = () => {
    fixture.ctx = { supabase:session("authenticated", owner), workspaceId:workspace, userId:owner, role:"owner", isOwner:true }
  }
  reconnect()
  const conversation = randomUUID()
  await db.query("insert into conversations(id,workspace_id,owner_id,project_id,title,agent) values ($1,$2,$3,$4,'Partnerships','vic')",
    [conversation,workspace,owner,projects[0]])
  const assignment = {id:"follow", agentKey:"growth", prompt:"Draft an unsent follow-up", skills:[], requiresProposal:true, landingBinding:{key:"test"}}
  async function stage(assignments=[assignment]) {
    const id = randomUUID()
    await db.query(`insert into project_briefs(id,workspace_id,owner_id,project_id,conversation_id,agent_key,goal,assignments)
      values($1,$2,$3,$4,$5,'growth','Follow up with Fir',$6)`, [id,workspace,owner,projects[0],conversation,JSON.stringify(assignments)])
    process.env.DOCK_TEST_SPECIALIST_BRIEF=id
    return id
  }
  const rows = async id => (await db.query("select * from task_runs where payload->>'briefId'=$1", [id])).rows
  const state = async id => (await db.query("select state,run_id from project_briefs where id=$1", [id])).rows[0]
  const legacy=await stage()
  assert.equal((await approve(legacy)).status,201)
  const [plain]=await rows(legacy)
  assert.equal(plain.specialist_fence,null)
  assert.equal(plain.payload.specialistReceipt,undefined)
  assert.equal(plain.payload.conversationId,undefined)
  assert.equal((await approve(legacy)).status,409)
  fixture.ctx={supabase:session("authenticated",peer),workspaceId:workspace,userId:peer,role:"member"}
  const shared=await GET(new Request("https://dock.invalid/api/briefs/"+legacy+"?progress=1"),{params:Promise.resolve({id:legacy})})
  assert.equal(shared.status,200)
  const status=await shared.json()
  assert.equal(status.state,"running")
  assert.equal(status.progress,undefined)
  reconnect()
  fixture.scheduled=0
  process.env.DOCK_TEST_SPECIALIST_ENROLL=workspace
  const first = await stage()
  const result = await approve(first)
  assert.equal(result.status, 201, JSON.stringify([await result.clone().json(), await state(first), await rows(first)]))
  async function verify(id) {
    const runs = await rows(id)
    assert.equal(runs.length, 1)
    const [run] = runs
    assert.deepEqual(await state(id), {state:"running",run_id:run.id})
    assert.equal(run.budget_cents,100)
    assert.equal(run.actor_kind,"owner")
    assert.equal(run.acting_as,owner)
    assert.equal(run.agent_key,"growth")
    assert.equal(run.project_id,projects[0])
    assert.equal(run.status,"queued")
    assert.deepEqual(run.payload, {
      briefId:id, conversationId:conversation, stepId:"follow", mode:"build", prompt:run.payload.prompt,
      dependsOnStepIds:[], dependsOnRunIds:[], requiresProposal:true, landingBinding:assignment.landingBinding,
      specialistReceipt:1,
    })
    assert.match(run.payload.prompt,/Draft an unsent follow-up/)
    assert.equal((await db.query("select id from task_run_events where run_id=$1 and kind='queued'", [run.id])).rowCount,1)
    assert.equal((await db.query("select id from ledger_entries where run_id=$1 and kind='run_started'", [run.id])).rowCount,1)
  }
  await verify(first)
  reconnect()
  const replay = await approve(first)
  assert.equal(replay.status,200)
  assert.deepEqual((await replay.json()).runIds, (await result.json()).runIds)
  assert.equal(fixture.scheduled,2)
  await verify(first)

  const negative = await stage()
  fixture.ctx.role = "member"
  assert.equal((await approve(negative)).status,403)
  fixture.ctx.workspaceId = other
  fixture.ctx.role = "owner"
  assert.equal((await approve(negative)).status,404)
  fixture.ctx = {supabase:session("authenticated", peer), workspaceId:workspace, userId:peer, role:"owner"}
  assert.equal((await approve(negative)).status,404)
  reconnect()
  await assert.rejects(db.query("update conversations set project_id=$1", [projects[1]]),/active specialist/)
  await db.query("update project_briefs set project_id=$1 where id=$2",[projects[1],negative])
  assert.equal((await approve(negative)).status,404)
  await db.query("update project_briefs set project_id=$1 where id=$2",[projects[0],negative])
  await db.query("update projects set monthly_spend_cap_cents=199")
  assert.equal((await approve(negative)).status,409)
  assert.deepEqual(await state(negative),{state:"proposed",run_id:null})
  await db.query("update project_briefs set state='approved',decided_at=now() where id=$1", [negative])
  assert.equal((await approve(negative)).status,409)
  assert.deepEqual(await state(negative),{state:"approved",run_id:null})
  await db.query("update projects set monthly_spend_cap_cents=null")
  await db.query("update project_briefs set state='cancelled' where id=$1", [negative])
  assert.equal((await approve(negative)).status,409)
  assert.deepEqual(await rows(negative), [])
  assert.equal(fixture.scheduled,2)

  // Interrupt at every write boundary. Reconnect with fresh JWTs and race two
  // requests. Only the winner of the final link schedules the two callbacks.
  for (const [table,action] of [
    ["project_briefs","update of decided_at when (new.decided_at is not null)"],
    ["task_runs","insert"],
    ["task_run_events","insert"],
    ["ledger_entries","insert"],
    ["project_briefs","update of run_id"],
  ]) {
    const id = await stage()
    const [operation, condition=""] = action.split(" when ")
    await db.query("create trigger interrupt before " + operation + " on " + table +
      " for each row " + (condition ? "when "+condition : "") + " execute function refuse()")
    const before = fixture.scheduled
    const failed = await approve(id)
    assert.equal(failed.status,500,table)
    assert.deepEqual(await state(id), {state:"approved",run_id:null})
    assert.equal(fixture.scheduled,before)
    await db.query("drop trigger interrupt on " + table)
    reconnect()
    const one = approve(id)
    reconnect()
    const recovered = await Promise.all([one,approve(id)])
    assert.equal(recovered.filter(r=>r.status===201).length,1,table)
    assert.ok(recovered.every(r=>[200,201,409].includes(r.status)),table)
    assert.equal(fixture.scheduled,before+2)
    await verify(id)
  }

  // A tick can finish an already-authorized assignment before link repair.
  // Losing event access must never grant a second run or replay that worker.
  const fast = await stage()
  const before = fixture.scheduled
  await db.query("revoke insert on task_run_events from service_role")
  assert.equal((await approve(fast)).status,500)
  const [fastRun] = await rows(fast)
  await db.query("update task_runs set status='succeeded',output='Unsent follow-up',spent_cents=7,finished_at=now() where id=$1", [fastRun.id])
  reconnect()
  assert.equal((await approve(fast)).status,500)
  assert.deepEqual(await state(fast),{state:"approved",run_id:null})
  await db.query("grant insert on task_run_events to service_role")
  // Same primary key but changed execution binding must not receive a trusted event.
  await db.query("update project_briefs set assignments=$2 where id=$1", [fast,JSON.stringify([{...assignment,requiresProposal:false}])])
  assert.equal((await approve(fast)).status,500)
  assert.equal((await db.query("select id from task_run_events where run_id=$1", [fastRun.id])).rowCount,0)
  await db.query("update project_briefs set assignments=$2 where id=$1", [fast,JSON.stringify([assignment])])
  reconnect()
  delete process.env.DOCK_TEST_SPECIALIST_ENROLL
  assert.equal((await approve(fast)).status,200)
  assert.deepEqual(await state(fast),{state:"succeeded",run_id:fastRun.id})
  assert.equal((await approve(fast)).status,200)
  assert.equal(fixture.scheduled,before)
  assert.equal((await rows(fast)).length,1)
  assert.equal((await db.query("select * from messages where meta->>'runId'=$1", [fastRun.id])).rowCount,1)
  assert.deepEqual((await db.query("select kind,cost_cents from ledger_entries where run_id=$1 order by kind", [fastRun.id])).rows,
    [{kind:"run_started",cost_cents:null},{kind:"run_succeeded",cost_cents:7}])

  process.env.DOCK_TEST_SPECIALIST_ENROLL=workspace
  const race = await stage()
  const approvals = await Promise.all([approve(race),approve(race)])
  assert.equal(approvals.filter(r=>r.status===201).length,1)
  await verify(race)
  const swarm = await stage([assignment,{...assignment,id:"edit",dependsOn:["follow"]}])
  assert.equal((await approve(swarm)).status,201)
  const team = await rows(swarm)
  assert.equal(team.length,2)
  const edit = team.find(r=>r.payload.stepId==="edit")
  assert.deepEqual(edit.payload.dependsOnRunIds,[team.find(r=>r.payload.stepId==="follow").id])
  assert.deepEqual(edit.payload.dependsOnStepIds,["follow"])
  assert.ok(team.every(r=>r.budget_cents===50 && !r.payload.conversationId && !r.payload.specialistReceipt))
})
