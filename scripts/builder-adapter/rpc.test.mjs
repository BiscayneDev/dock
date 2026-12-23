import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { spawn, fork } from "node:child_process"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { createClient } from "@supabase/supabase-js"
import { cluster } from "./postgres.mjs"
import { api } from "../../test/builder-harness.mjs"
import { fakeHost } from "./fixture.mjs"
import { loadSdk, nanocodeBuilder } from "./runtime.mjs"
import { benchmark, syntheticDraft, fixture } from "../../lib/factory/benchmark.ts"
import { artifactHash } from "../../lib/decisions.ts"

const sql = path => readFileSync(new URL("../../db/" + path + ".sql", import.meta.url), "utf8")
const owner = randomUUID(), member = randomUUID(), stranger = randomUUID(), workspace = randomUUID()

const full = process.env.DOCK_TEST_ALL_MIGRATIONS === "1"

// Local shims for Supabase-managed objects referenced by the unmodified migration chain.
async function migrate(db) {
  await db.query(`
    create table auth.users(id uuid primary key);
    create function auth.email() returns text language sql stable as $$select null::text$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    create function storage.foldername(text) returns text[] language sql immutable as $$select string_to_array($1,'/')$$;
    alter default privileges in schema public grant all on tables to authenticated,service_role;
  `)
  const files = readdirSync(new URL("../../db/migrations/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort()
  for (const file of files) {
    try { await db.query(sql("migrations/"+file.slice(0,-4))) }
    catch (err) { throw Error(file+": "+err.message,{cause:err}) }
  }
}

async function prepareSubset(db) {
  // 0005 and 0012 were applied by cluster(). Use the verbatim policies for the
  // relevant tables from 0022, without bootstrapping all other Dock subsystems.
  const source = sql("migrations/0022_workspace_members")
  function section(start, end) {
    const a = source.indexOf(start), b = source.indexOf(end, a)
    assert.ok(a >= 0 && b > a)
    return source.slice(a,b)
  }
  await db.query("alter table task_runs drop column acting_as, drop column actor_kind, drop column actor_ref")
  await db.query(sql("migrations/0015_run_actor"))
  await db.query(section("create table if not exists public.workspace_members", "create or replace function public.workspace_role"))
  await db.query(section("drop policy if exists task_runs_all_owner", "-- devices"))
  await db.query(section("drop policy if exists decisions_all_owner", "-- knowledge_documents"))
  await db.query(section("drop policy if exists task_run_events_select_owner", "-- messages:"))
}

async function prepare(db) {
  if (!full) await prepareSubset(db)
  await db.query(`
    create or replace function auth.uid() returns uuid language sql stable as
      $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    alter role service_role bypassrls;
    grant usage on schema public,auth to service_role,authenticated,anon;
    grant authenticated,anon,service_role to rpc_login;
  `)
  if (!full) {
    await db.query(`
      grant select,insert,update,delete on task_runs,decisions to authenticated;
      grant insert on decision_verdicts to authenticated;
      grant all on all tables in schema public to service_role;
    `)
    const paybox = sql("migrations/0032_paybox_budgets")
    await db.query(paybox.slice(paybox.indexOf("alter table public.task_runs"),paybox.indexOf("create table if not exists public.paybox_budgets")))
  }
  await db.query(sql("pilots/builder-v1"))
  if (full) {
    await db.query("insert into auth.users values ($1),($2),($3)",[owner,member,stranger])
    await db.query("insert into users(id,email) select id,id::text||'@example.invalid' from auth.users")
    await db.query("insert into workspaces(id,owner_id) values ($1,$2)",[workspace,owner])
    await db.query("insert into workspace_members(workspace_id,user_id,role) values ($1,$2,'member')",[workspace,member])
    return
  }
  await db.query("insert into users values ($1),($2),($3)", [owner,member,stranger])
  await db.query("insert into workspaces values ($1,$2)", [workspace,owner])
  await db.query("insert into workspace_members(workspace_id,user_id,role) values ($1,$2,'owner'),($1,$3,'member')",
    [workspace,owner,member])
}

// Temporary JWTs and login exist only inside this local fixture. No environment
// supabase URL or user token is used. Each RPC is an independent HTTP transaction.
async function start(root, t) {
  const pg = await cluster(root,t,full ? migrate : undefined)
  const password = randomBytes(32).toString("hex")
  const secret = randomBytes(32).toString("hex")
  await pg.db.query("create role rpc_login login noinherit password '" + password + "'")
  await prepare(pg.db)
  const port = randomInt(48001,61000)
  const url = "http://127.0.0.1:" + port
  const proc = spawn(process.env.POSTGREST_BIN, [], { env: {
    PGRST_DB_URI: "postgres://rpc_login:" + password + "@127.0.0.1:" + pg.port + "/postgres",
    PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: secret, PGRST_SERVER_HOST: "127.0.0.1",
    PGRST_SERVER_PORT: String(port), PGRST_LOG_LEVEL: "error",
  }, stdio: ["ignore","ignore","pipe"] })
  proc.stderr.resume()
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc,"exit")
      proc.kill()
      await exited
    }
  })
  for (let i=0;i<100;i++) {
    if (proc.exitCode !== null) throw Error("PostgREST exited")
    if (await fetch(url).then(r => r.ok).catch(() => false)) break
    await delay(80)
  }
  function session(role, sub) {
    const encode = o => Buffer.from(JSON.stringify(o)).toString("base64url")
    const data = encode({alg:"HS256",typ:"JWT"})+"."+encode({role,sub,exp:Math.floor(Date.now()/1000)+300})
    const jwt = data+"."+createHmac("sha256",secret).update(data).digest("base64url")
    return createClient(url, jwt, { auth: { persistSession:false,autoRefreshToken:false,detectSessionInUrl:false },
      global:{fetch:(input,init) => {
        const dest = new URL(input)
        assert.equal(dest.origin,url)
        dest.pathname=dest.pathname.replace(/^\/rest\/v1/,"")
        return fetch(dest,{...init,redirect:"error"})
      }} })
  }
  return { ...pg, session }
}

test("PostgREST RPCs under service, authenticated member and anonymous roles", async t => {
  const root = mkdtempSync("/tmp/dock-rpc-")
  let {db, session, connect, restart} = await start(root,t)
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const service = session("service_role",owner), second = session("service_role",owner)
  const user = session("authenticated",owner), peer = session("authenticated",member)
  const foreign = session("authenticated",stranger), anon = session("anon",stranger)
  const sample = fixture("mock-v2",0)
  const adapter = {
    owner, workspace, engine:"nanocode-ts/405c3b6", transactions:service,
    prompt:sample.receipts[0].evidence, snapshot:sample.scope.initialCommit, capabilities:sample.scope.capabilities,
    estimate:stage => stage==="build" ? 2 : 0,
    perform(stage,revision,context) {
      const items = sample.receipts.filter(e => e.stage===stage)
      const { model,evidence,checks,critique }=items[Math.min(revision,items.length-1)]
      if (stage==="build") {
        const result = {model,evidence,cents:2,meter:[{costUsd:0.02,model,status:200}]}
        if (!context) return result
        return (async () => {
          await context.record("reserve",{index:0})
          await context.record("price",{index:0,call:result.meter[0]})
          await context.record("checkpoint",{result})
          return result
        })()
      }
      return {evidence,checks,critique,cents:0}
    },
  }
  api.registerPilot(service,adapter)
  api.registerPilot(user,adapter)
  api.setContext({userId:owner,workspaceId:workspace,supabase:user})
  const enqueue = id => api.enqueueRun(service,{ownerId:owner,workspaceId:workspace,agentKey:"builder",
    target:"cloud",prompt:adapter.prompt,budgetCents:10,builderPilot:true,builderRunId:id})
  const tick = id => api.executeQueuedRunById(service,id)
  const one = async (query,params=[]) => (await db.query(query,params)).rows[0]
  const run = id => one("select * from task_runs where id=$1",[id])
  const card = id => one("select * from decisions where requested_by_run=$1 and status='pending'",[id])
  const vote = (d,hash=d.artifact_hash) => api.PATCH(new Request("http://localhost/api/decisions/"+d.id,
    {method:"PATCH",body:JSON.stringify({verdict:"approve",artifactHash:hash})}),{params:Promise.resolve({id:d.id})})
  // Raising from a trigger forces a real server-side failure between statements.
  async function fault(table, operation, when) {
    await db.query(`create or replace function fixture_interrupt() returns trigger language plpgsql as $$
      begin raise exception 'test interruption'; end $$;
      create trigger fixture_fault before ${operation} on ${table} for each row when (${when}) execute function fixture_interrupt()`)
    return () => db.query("drop trigger fixture_fault on " + table)
  }
  const id = randomUUID()
  await t.test("failed enrollment leaves neither a run nor an event", async () => {
    const clear = await fault("task_run_events","insert","new.kind='queued'")
    await assert.rejects(enqueue(id), /transaction refused/)
    assert.equal(await run(id), undefined)
    await clear()
  })
  await enqueue(id)
  assert.equal((await enqueue(id)).id,id)
  assert.equal((await one("select count(*)::int n from task_run_events where run_id=$1",[id])).n,1)
  assert.equal(await tick(id),"awaiting_approval")
  const spec = await card(id)
  const pin = (await run(id)).builder_fence.pin
  const args = { p_run:id,p_workspace:workspace,p_owner:owner,p_pin:pin,p_decision:spec.id,
    p_hash:spec.artifact_hash,p_status:"approved",p_reason:null,p_reconcile:false }
  await t.test("0022 members can read but cannot edit pilot state or invoke service RPCs", async () => {
    assert.equal((await peer.from("task_runs").select("id").eq("id",id)).data.length,1)
    assert.equal((await foreign.from("task_runs").select("id").eq("id",id)).data.length,0)
    for (const caller of [anon,peer,foreign,user]) {
      assert.equal((await caller.rpc("builder_vote_v1",args)).error?.code,"42501")
      assert.equal((await caller.rpc("builder_write_v1", {p_run:id,p_workspace:workspace,p_owner:owner,p_pin:pin,
        p_op:"renew",p_body:{}})).error?.code,"42501")
    }
    assert.deepEqual((await peer.from("task_runs").update({builder_fence:null,status:"queued"}).eq("id",id).select()).data,[])
    assert.deepEqual((await peer.from("decisions").update({status:"approved"}).eq("id",spec.id).select()).data,[])
    assert.equal((await peer.from("decision_verdicts").insert({decision_id:spec.id,workspace_id:workspace,
      actor_id:member,verdict:"approve",status:"approved",artifact_hash:spec.artifact_hash})).error?.code,"42501")
    assert.equal((await service.rpc("builder_vote_v1",{...args,p_owner:member})).data,false)
    assert.equal((await service.rpc("builder_vote_v1",{...args,p_workspace:randomUUID()})).data,false)
    await db.query("update workspace_members set role='member' where user_id=$1",[owner])
    assert.equal((await service.rpc("builder_vote_v1",args)).data,false)
    await db.query("update workspace_members set role='owner' where user_id=$1",[owner])
    assert.equal((await card(id)).status,"pending")
    assert.equal((await run(id)).paybox_eligible,false)
    const plain = {workspace_id:workspace,owner_id:member,actor_kind:"owner",acting_as:member,
      agent_key:"builder",target:"cloud",budget_cents:5,payload:{}}
    const ordinary = await peer.from("task_runs").insert(plain).select().single()
    assert.equal(ordinary.error,null)
    assert.equal(ordinary.data.max_attempts,3)
    assert.equal((await peer.from("task_runs").update({status:"cancelled"}).eq("id",ordinary.data.id).select()).data.length,1)
    assert.equal((await peer.from("task_runs").insert({...plain,builder_fence:{pin}})).error?.code,"42501")
    assert.equal((await peer.from("task_runs").insert({...plain,payload:{builderPilot:true}})).error?.code,"42501")
  })
  await t.test("faults between claim, verdict, grant and requeue roll back completely", async () => {
    for (const [table,op,when] of [["decision_verdicts","insert","true"],
      ["task_run_events","insert","new.kind='approval_granted'"],["task_runs","update","new.status='queued'"]]) {
      const clear = await fault(table,op,when)
      const response = await service.rpc("builder_vote_v1",args)
      assert.match(response.error.message,/test interruption/)
      await clear()
      assert.equal((await card(id)).id,spec.id)
      assert.equal((await one("select count(*)::int n from decision_verdicts where decision_id=$1",[spec.id])).n,0)
      assert.equal((await one("select count(*)::int n from task_run_events where run_id=$1 and kind='approval_granted'",[id])).n,0)
    }
  })
  await t.test("two HTTP clients race to claim the same decision",async () => {
    const results = await Promise.all([service,second].map(c=>c.rpc("builder_vote_v1",args)))
    assert.deepEqual(results.map(r=>r.data).sort(),[false,true])
  })
  assert.equal(await tick(id),"awaiting_approval")
  const preview = await card(id)
  assert.equal((await vote(preview,spec.artifact_hash)).status,409)
  assert.equal((await vote(preview)).status,200)
  assert.equal(await tick(id),"succeeded")
  assert.equal((await run(id)).spent_cents,4)
  await t.test("lease generation, budget, fault after event and duplicate spend",async () => {
    const r = randomUUID()
    await enqueue(r)
    const pin = (await run(r)).builder_fence.pin
    const reserved = await one("select * from claim_task_run('lease',120)")
    assert.equal(reserved.id,r)
    await db.query("update task_runs set status='running' where id=$1",[r])
    const previous = reserved.builder_fence.cursor
    const receipt = {...sample.receipts[0],id:previous,binding:previous,previous,cents:2}
    const params = {p_run:r,p_workspace:workspace,p_owner:owner,p_pin:pin,p_op:"step",
      p_body:{worker:"lease",attempt:reserved.attempts,spent:0,previous,receipt,next:artifactHash(receipt),destination:"spec"}}
    const send = (c,overrides={}) => c.rpc("builder_write_v1",{...params,p_body:{...params.p_body,...overrides}})
    for (const change of [{attempt:2},{worker:"stranger"},{spent:1},{previous:"stale"},{receipt:{...receipt,cents:11}}])
      assert.ok((await send(service,change)).error)
    await db.query("update task_runs set lease_until=now()-interval '1 minute' where id=$1",[r])
    assert.ok((await send(service)).error)
    await db.query("update task_runs set lease_until=now()+interval '1 minute' where id=$1",[r])
    const clear = await fault("task_runs","update","new.spent_cents>old.spent_cents")
    assert.match((await send(service)).error.message,/test interruption/)
    await clear()
    assert.equal((await run(r)).spent_cents,0)
    const count = async () => (await one("select count(*)::int n from task_run_events where run_id=$1 and kind='builder_step'",[r])).n
    assert.equal(await count(),0)
    const results = await Promise.all([send(service),send(second)])
    assert.deepEqual(results.map(x=>x.data.replayed).sort(),[false,true])
    assert.equal((await run(r)).spent_cents,2)
    assert.equal(await count(),1)
    assert.match((await send(service,{receipt:{...receipt,cents:3}})).error.message,/conflicting retry/)
    await db.query("update task_runs set status='cancelled' where id=$1",[r])
  })
  await t.test("queue tick reclaims an interrupted lease and resumes at the committed cursor",async () => {
    const r = randomUUID()
    await enqueue(r)
    const clear = await fault("decisions","insert","true")
    assert.equal(await tick(r),"pilot_interrupted")
    await clear()
    assert.equal((await run(r)).status,"running")
    assert.equal(await card(r),undefined)
    await db.query("update task_runs set lease_until=now()-interval '1 minute' where id=$1",[r])
    const result = await api.runTick(service,{workerId:"retry",maxRuns:1,deadlineMs:Date.now()+60000})
    assert.deepEqual(result.outcomes,[{runId:r,outcome:"awaiting_approval"}])
    assert.equal((await run(r)).attempts,2)
    assert.equal((await one("select count(*)::int n from task_run_events where run_id=$1 and kind='builder_step'",[r])).n,2)
    const d = await card(r)
    const reject = {...args,p_run:r,p_decision:d.id,p_hash:d.artifact_hash,p_pin:(await run(r)).builder_fence.pin,
      p_status:"changes_requested",p_reason:"Revise dashboard"}
    assert.equal((await service.rpc("builder_vote_v1",reject)).data,true)
    assert.equal((await run(r)).status,"cancelled")
    assert.equal((await service.rpc("builder_vote_v1",reject)).data,false)
  })
  await t.test("four expired pilot claims exhaust the queue budget",async () => {
    const r = randomUUID()
    await enqueue(r)
    for (let attempt=1;attempt<=4;attempt++) {
      const claim = await one("select * from claim_task_run('lost',120)")
      assert.equal(claim.id,r)
      assert.equal(claim.attempts,attempt)
      await db.query("update task_runs set lease_until=now()-interval '1 minute' where id=$1",[r])
    }
    assert.equal(await one("select * from claim_task_run('lost',120)"),undefined)
    assert.equal((await run(r)).status,"failed")
    assert.equal((await run(r)).spent_cents,0)
  })
  await t.test("dispatch reservation is exclusive and binds lease, charge and evidence",async () => {
    const r = randomUUID()
    await enqueue(r)
    assert.equal(await tick(r),"awaiting_approval")
    assert.equal((await vote(await card(r))).status,200)
    api.registerPilot(service,{...adapter,perform(stage,revision) {
      if (stage==="build") throw Error("stop before dispatch")
      return adapter.perform(stage,revision)
    }})
    try { assert.equal(await tick(r),"pilot_interrupted") }
    finally { api.registerPilot(service,adapter) }
    const row = await run(r)
    const send = (client,op,body) => client.rpc("builder_write_v1",{
      p_run:r,p_workspace:workspace,p_owner:owner,p_pin:row.builder_fence.pin,p_op:op,
      p_body:{worker:row.lease_owner,attempt:row.attempts,previous:row.builder_fence.cursor,spent:0,...body},
    })
    assert.ok((await send(service,"reserve",{index:0,attempt:1})).error)
    const race = await Promise.all([service,second].map(c=>send(c,"reserve",{index:0})))
    assert.equal(race.filter(x=>x.data?.stored).length,1)
    assert.equal(race.filter(x=>x.error).length,1)
    assert.ok((await send(service,"reserve",{index:1})).error)
    const result = adapter.perform("build",0)
    const price = {index:0,call:result.meter[0]}
    assert.ok((await send(service,"price",{...price,worker:"old"})).error)
    assert.equal((await send(service,"price",price)).data.stored,true)
    assert.ok((await send(service,"price",price)).error)
    for (const edit of [{cents:0},{meter:[]},{raw:"no raw drafts"}])
      assert.ok((await send(service,"checkpoint",{result:{...result,...edit}})).error)
    assert.equal((await send(service,"checkpoint",{result})).data.stored,true)
    assert.ok((await send(service,"checkpoint",{result})).error)
    assert.deepEqual((await send(second,"recover",{})).data.result,result)
    await db.query("update task_runs set status='cancelled' where id=$1",[r])
  })
  for (const mode of ["complete","pending","priced"]) {
    const loseReceipt = mode==="pending"
    const label = mode==="priced" ? "priced turn without artifact stops on a fresh machine"
      : loseReceipt ? "ambiguous SDK dispatch stops with known partial spend and no resend"
      : "WASM recovery on a fresh machine completes both gates with one debit per build"
    await t.test(label, async () => {
      const r = randomUUID()
      const sdk = await loadSdk(process.env.NANOCODE_ARCHIVE,mkdtempSync(root+"/parent-"))
      const rows = benchmark().suite.cases[0].deals
      const counts = []
      const buildPrompt = revision => sample.receipts[revision].evidence
      const engine = nanocodeBuilder(sdk,mkdtempSync(root+"/fresh-"),{
        ...adapter, buildPrompt,
        perform(stage,revision) {
          const out = adapter.perform(stage,revision)
          if (stage==="review") out.critique = { ...out.critique,
            authorModel:"anthropic/claude-haiku-5-5",criticModel:"openai/mock-independent" }
          return out
        },
      }, revision => {
        const host = fakeHost(JSON.stringify(syntheticDraft(Boolean(revision))),rows)
        counts.push(host.counts)
        return host
      })
      let exitCode, failure
      api.registerPilot(service,{...engine,async perform(stage,revision,context) {
        if (stage!=="build") return engine.perform(stage,revision,context)
        const job = {...context,revision,snapshot:engine.snapshot,prompt:buildPrompt(revision)}
        const child = fork(new URL("./interrupted-turn.mjs",import.meta.url),[],{
          env:{PATH:"/usr/bin:/bin",NANOCODE_ARCHIVE:process.env.NANOCODE_ARCHIVE},timeout:60000,
        })
        child.on("message",async ({op,data})=>{
          try {
            assert.ok(["reserve","price","checkpoint"].includes(op))
            await context.record(op,data)
            child.send("stored")
          } catch (error) { failure = error; child.kill() }
        })
        const exit = once(child,"exit")
        child.send({root:mkdtempSync(root+"/lost-"),job,rows,mode,draft:JSON.stringify(syntheticDraft(false))})
        ;[exitCode] = await exit
        throw Error("No worker result")
      }})
      try {
        await enqueue(r)
        assert.equal((await run(r)).max_attempts,4)
        assert.equal(await tick(r),"awaiting_approval")
        assert.equal((await vote(await card(r))).status,200)
        assert.equal(await tick(r),"pilot_interrupted")
        if (failure) throw failure
        assert.equal(exitCode,loseReceipt ? 78 : mode==="priced" ? 79 : 77)
        assert.equal((await run(r)).spent_cents,0)
        api.registerPilot(service,engine)
        await db.query("update task_runs set lease_until=now()-interval '1 minute' where id=$1",[r])
        const result = await api.runTick(service,{workerId:"recover",maxRuns:1,deadlineMs:Date.now()+60000})
        if (mode==="priced") {
          assert.deepEqual(result.outcomes,[{runId:r,outcome:"failed:missing build checkpoint"}])
          assert.deepEqual(counts,[])
          assert.equal((await run(r)).spent_cents,2)
          assert.equal(await card(r),undefined)
          return
        }
        if (loseReceipt) {
          assert.deepEqual(result.outcomes,[{runId:r,outcome:"failed:unknown cost"}])
          assert.deepEqual(counts,[])
          assert.equal((await run(r)).spent_cents,1)
          assert.equal((await run(r)).status,"failed")
          assert.equal(await card(r),undefined)
          const event = await one("select data from task_run_events where run_id=$1 and kind='builder_unpriced'",[r])
          assert.deepEqual(event.data.meter.map(c=>c.costUsd),[0.007,null])
          return
        }
        assert.deepEqual(result.outcomes,[{runId:r,outcome:"awaiting_approval"}])
        assert.deepEqual(counts.map(f=>f()),[{requests:2,reads:1}])
        assert.equal((await vote(await card(r))).status,200)
        assert.equal(await tick(r),"succeeded")
        const saved = await run(r)
        assert.equal(saved.attempts,4)
        assert.equal(saved.spent_cents,4)
        assert.equal((await one("select count(*)::int n from task_run_events where run_id=$1 and kind='builder_step' and data->>'stage'='build'",[r])).n,2)
      } finally { api.registerPilot(service,adapter) }
    })
  }
  await t.test("expired vote cannot resume, unknown partial cost cannot stage",async () => {
    const r = randomUUID()
    await enqueue(r)
    assert.equal(await tick(r),"awaiting_approval")
    const d = await card(r)
    await db.query("update decisions set expires_at=now()-interval '1 minute' where id=$1",[d.id])
    assert.equal((await service.rpc("builder_vote_v1",{...args,p_run:r,p_pin:(await run(r)).builder_fence.pin,
      p_decision:d.id,p_hash:d.artifact_hash})).data,false)
    assert.equal((await run(r)).status,"awaiting_approval")
    await db.query("update decisions set expires_at=$1 where id=$2",[d.expires_at,d.id])
    assert.equal((await vote(d)).status,200)
    api.registerPilot(service,{...adapter,perform(stage,revision) {
      const out = adapter.perform(stage,revision)
      if (stage==="build") out.meter.push({costUsd:null,model:out.model,status:200})
      return out
    }})
    try { assert.equal(await tick(r),"failed:unknown cost") }
    finally { api.registerPilot(service,adapter) }
    assert.equal((await run(r)).spent_cents,2)
    assert.equal((await run(r)).status,"failed")
    assert.equal((await one("select data from task_run_events where run_id=$1 and kind='builder_unpriced'",[r])).data.knownCents,2)
  })
  await t.test("recovery after database restart requires an exact durable verdict",async () => {
    const r = randomUUID()
    await enqueue(r)
    assert.equal(await tick(r),"awaiting_approval")
    const d = await card(r), current = await run(r)
    const reconcile = { ...args,p_run:r,p_pin:current.builder_fence.pin,p_decision:d.id,p_hash:d.artifact_hash,p_reconcile:true }
    await db.query("update decisions set status='approved',decided_by=$1,decided_at=now() where id=$2",[owner,d.id])
    assert.equal((await service.rpc("builder_vote_v1",reconcile)).data,false)
    await db.query("insert into decision_verdicts(decision_id,workspace_id,actor_id,verdict,status,artifact_hash) values ($1,$2,$3,'approve','approved',$4)",
      [d.id,workspace,owner,d.artifact_hash])
    await db.end()
    restart()
    db = await connect()
    for (let i=0;i<80;i++) {
      const ready = await service.from("task_runs").select("id").eq("id",r)
      if(!ready.error) break
      await delay(100)
    }
    assert.equal((await service.rpc("builder_vote_v1",{...reconcile,p_hash:spec.artifact_hash})).data,false)
    assert.equal(await api.reconcilePilot(service,r,d.id),true)
    assert.equal((await second.rpc("builder_vote_v1",reconcile)).data,true)
    assert.equal((await run(r)).status,"queued")
    assert.equal((await one("select count(*)::int n from task_run_events where run_id=$1 and kind='approval_granted'",[r])).n,1)
    await assert.rejects(db.query(sql("pilots/builder-v1-down")),/drain pilot first/)
    await db.query("rollback")
    await db.query("update task_runs set status='cancelled' where id=$1",[r])
    await db.query(sql("pilots/builder-v1-down"))
    assert.equal((await one("select count(*)::int n from pg_proc where proname in ('builder_write_v1','builder_vote_v1')")).n,0)
  })
})
