// NODE_PATH points to the isolated Postgres test installation. No runtime dependency.
import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { readFile } from "node:fs/promises"
const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite")

async function fixture(t) {
  const db = new PGlite()
  t.after(() => db.close())
  const [workspaceId, ownerId, runId, other, connectionId] = Array.from({length:5}, () => randomUUID())
  await db.exec(`
    create role authenticated;
    create role anon;
    create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create table public.workspaces(id uuid primary key, owner_id uuid not null);
    create table public.workspace_members(workspace_id uuid,user_id uuid,role text);
    create table public.task_run_events(run_id uuid,kind text,data jsonb);
    grant usage on schema auth to authenticated;
    grant select on public.workspace_members to authenticated;
    create table public.task_runs(id uuid primary key, workspace_id uuid, owner_id uuid,
      acting_as uuid,actor_kind text default 'owner',
      target text default 'cloud', agent_key text default 'synthetic', status text default 'running', budget_cents int default 10,
      spent_cents int default 1, attempts int default 1, lease_owner text default 'worker', lease_until timestamptz default now() + interval '5 minutes');
    create table public.workspace_paybox_connections(id uuid primary key, workspace_id uuid, owner_id uuid,
      wallet_address text default 'synthetic-address', wallet_credential_id text default 'synthetic-credential',
      network text default 'devnet', revoked_at timestamptz);
  `)
  await db.query("insert into workspaces values ($1,$2)",[workspaceId,ownerId])
  await db.query("insert into workspace_members values ($1,$2,'owner')",[workspaceId,ownerId])
  await db.query("insert into workspace_paybox_connections(id,workspace_id,owner_id) values ($1,$2,$3)",[connectionId,workspaceId,ownerId])
  const migration = await readFile(new URL("../db/migrations/0032_paybox_budgets.sql",import.meta.url),"utf8")
  await db.exec(migration)
  await db.exec(migration)
  const as = async (role, actor=ownerId) => {
    await db.exec("reset role")
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[actor])
    await db.exec("set role " + role)
  }
  await db.exec("grant insert,update,select on public.task_runs to authenticated")
  const enqueue=async id=>{
    await as("authenticated")
    await db.query("insert into task_runs(id,workspace_id,owner_id,acting_as,status,attempts,lease_owner,lease_until,spent_cents) values ($1,$2,$3,$3,'queued',0,null,null,0)",[id,workspaceId,ownerId])
    await db.exec("reset role")
    await db.query("update task_runs set status='running',lease_owner='worker',attempts=1,lease_until=now()+interval '5 minutes',spent_cents=1 where id=$1",[id])
    await db.query("insert into task_run_events values ($1,'started',jsonb_build_object('worker','worker','attempt',1))",[id])
  }
  await enqueue(runId)
  const client = {
    async rpc(name,args) {
      const params = Object.keys(args).map((key,i) => key+" => $"+(i+1)).join(",")
      const result = await db.query("select public."+name+"("+params+") as data",Object.values(args))
      return result.rows[0]
    },
  }
  return {db,as,enqueue,client,workspaceId,ownerId,runId,other,connectionId}
}

import { authorizePayboxBudget, revokePayboxBudget, readPayboxBudget, payboxBudget } from "../lib/paybox-budget.ts"

async function scenario(t) {
  const f = await fixture(t)
  const {client,workspaceId,ownerId,runId} = f
  const scope = {workspaceId,connectionId:f.connectionId,agentKey:"synthetic",scopeHash:"a".repeat(64),walletAddress:"synthetic-address",network:"devnet"}
  const grant = { ...scope, perCallAtomic:"1000", capAtomic:"1500", expiresAt:new Date(Date.now()+60000).toISOString() }
  const input = { ...scope, runId, ownerId, requestHash:"b".repeat(64), amountAtomic:"900" }
  return {...f,grant,input,budget:payboxBudget(client)}
}

test("only the workspace owner can grant and revoke, service alone can claim", async t => {
  const {client,grant,as,other,budget,input,db} = await scenario(t)
  await as("authenticated",other)
  await assert.rejects(authorizePayboxBudget(client,grant))
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await assert.rejects(authorizePayboxBudget(client,grant))
  await assert.rejects(budget.reserve(input))
  await assert.rejects(db.query("select * from paybox_budgets"))
  assert.equal((await readPayboxBudget(client,grant)).active,true)
  await as("authenticated",other)
  assert.equal(await readPayboxBudget(client,grant),null)
  await assert.rejects(revokePayboxBudget(client,grant))
  await as("service_role")
  await assert.rejects(revokePayboxBudget(client,grant))
  assert.deepEqual(await budget.reserve(input),{state:"reserved",fresh:true})
})

test("one claim and one admission per operation; settlement survives grant revocation",async t=>{
  const {as,db,client,grant,input,budget}=await scenario(t)
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await assert.rejects(budget.recheck(input))
  // PGlite serializes requests. This exercises durable replay, not multi-session lock scheduling.
  const claims=await Promise.all([budget.reserve(input),payboxBudget(client).reserve(input)])
  assert.equal(claims.filter(c=>c.fresh).length,1)
  await assert.rejects(budget.reserve({...input,amountAtomic:"2"}))
  const confirmation={...input,receiptHash:"c".repeat(64)}
  await assert.rejects(budget.finalize(confirmation))
  await budget.recheck(input)
  await assert.rejects(budget.recheck(input))
  await budget.hold(input)
  await as("authenticated")
  assert.equal((await readPayboxBudget(client,grant)).heldAtomic,input.amountAtomic)
  await revokePayboxBudget(client,grant)
  await as("service_role")
  await budget.finalize(confirmation)
  await budget.finalize(confirmation)
  await assert.rejects(budget.finalize({...confirmation,receiptHash:"d".repeat(64)}))
  await assert.rejects(budget.hold(input))
  await as("authenticated")
  assert.equal(await readPayboxBudget(client,grant),null)
  await db.exec("reset role")
  assert.deepEqual((await db.query("select state,receipt_hash from paybox_reservations")).rows,
    [{state:"settled",receipt_hash:confirmation.receiptHash}])
})

test("shared cap applies across runs, including unknown settlement and sub-cent charges",async t=>{
  const {as,enqueue,client,grant,input,budget}=await scenario(t)
  const runId=randomUUID()
  await enqueue(runId)
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await budget.reserve(input)
  await budget.recheck(input)
  await budget.hold(input)
  const second={...input,runId,requestHash:"d".repeat(64)}
  await assert.rejects(budget.reserve({...second,amountAtomic:"601"}))
  await budget.reserve({...second,amountAtomic:"600"})
  await assert.rejects(budget.reserve({...input,requestHash:"e".repeat(64),amountAtomic:"1"}))
  await as("authenticated")
  const view=await readPayboxBudget(client,grant)
  assert.equal(view.reservedAtomic,"600")
  assert.equal(view.heldAtomic,"900")
})

test("scope, amounts, remaining run budget, lease and connection fail closed",async t=>{
  const {as,db,client,grant,input,budget,other}=await scenario(t)
  await as("authenticated")
  for(const patch of [{connectionId:other},{capAtomic:"1000001"},{perCallAtomic:"1001"},{expiresAt:"2999-01-01"},{capAtomic:"0"},{capAtomic:"999"},{expiresAt:"2000-01-01"},{walletAddress:"other"}])
    await assert.rejects(authorizePayboxBudget(client,{...grant,...patch}))
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  for(const patch of [{ownerId:other},{connectionId:other},{workspaceId:other},{agentKey:"foreign"},{scopeHash:"d".repeat(64)},
    {runId:other},{walletAddress:"foreign"},{network:"mainnet"},{amountAtomic:"0"},{amountAtomic:"1.1"},
    {amountAtomic:"1001"},{requestHash:"bad"}])
    await assert.rejects(budget.reserve({...input,...patch}))
  for(const [column,value,restore] of [
    ["status","cancelled","running"],["target","home","cloud"],["spent_cents",10,1],
    ["lease_until","2000-01-01",new Date(Date.now()+60000).toISOString()],
  ]){
    await db.exec("reset role")
    await db.query("update task_runs set "+column+"=$1",[value])
    await as("service_role")
    await assert.rejects(budget.reserve(input))
    await db.exec("reset role")
    await db.query("update task_runs set "+column+"=$1",[restore])
  }
  await as("service_role")
  await budget.reserve(input)
  await db.exec("reset role")
  await db.exec("update workspace_paybox_connections set wallet_credential_id='changed'")
  await as("service_role")
  await assert.rejects(budget.recheck(input))
  await as("authenticated")
  assert.equal((await readPayboxBudget(client,grant)).active,false)
})

test("revoking after reservation denies submission, replacement cannot revive the same request",async t=>{
  const {as,client,grant,input,budget}=await scenario(t)
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await budget.reserve(input)
  await as("authenticated")
  await revokePayboxBudget(client,grant)
  await as("service_role")
  await assert.rejects(budget.recheck(input))
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await assert.rejects(budget.reserve(input))
  await assert.rejects(budget.recheck(input))
})

test("lost or malformed RPC responses never grant permission",async()=>{
  const input={amountAtomic:"1"}
  for (const data of [null,{}, {state:"reserved",fresh:"true"},{state:"settled",fresh:true}]) {
    const budget=payboxBudget({rpc:async()=>({data})})
    await assert.rejects(budget.reserve(input))
    await assert.rejects(budget.recheck(input))
  }
})

test("pre-signing failure cannot submit, settle or reuse its key",async t=>{
  const {as,client,grant,input,budget}=await scenario(t)
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await budget.reserve(input)
  await budget.hold(input)
  await budget.hold(input)
  assert.deepEqual(await budget.reserve(input),{state:"blocked",fresh:false})
  await assert.rejects(budget.recheck(input))
  await assert.rejects(budget.finalize({...input,receiptHash:"e".repeat(64)}))
  await budget.reserve({...input,requestHash:"c".repeat(64)})
})

test("member writes cannot impersonate an owner or a worker, even on a trusted run",async t=>{
  const {as,db,client,grant,input,budget,other,workspaceId,ownerId}=await scenario(t)
  await db.query("insert into workspace_members values ($1,$2,'member')",[workspaceId,other])
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  const forged=randomUUID()
  await as("authenticated",other)
  await db.query("insert into task_runs(id,workspace_id,owner_id,acting_as,paybox_eligible) values ($1,$2,$3,$3,true)",[forged,workspaceId,ownerId])
  await db.query("update task_runs set status='running',paybox_eligible=true")
  await db.exec("reset role")
  await db.query("insert into task_run_events values ($1,'started',jsonb_build_object('worker','worker','attempt',1))",[forged])
  await as("service_role")
  await assert.rejects(budget.reserve({...input,runId:forged}))
  await assert.rejects(budget.reserve(input))
})

test("owner demotion or a replacement lease denies admission after reservation",async t=>{
  const {as,db,client,grant,input,budget}=await scenario(t)
  await as("authenticated")
  await authorizePayboxBudget(client,grant)
  await as("service_role")
  await budget.reserve(input)
  await db.exec("reset role; update workspace_members set role='member'")
  await as("service_role")
  await assert.rejects(budget.recheck(input))
  await db.exec("reset role; update workspace_members set role='owner'; update task_runs set attempts=2,lease_owner='next'")
  await db.query("insert into task_run_events values ($1,'started',jsonb_build_object('worker','next','attempt',2))",[input.runId])
  await as("service_role")
  await assert.rejects(budget.recheck(input))
})
