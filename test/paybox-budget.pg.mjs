// NODE_PATH=../../pg-stage/node_modules node --test test/paybox-budget.pg.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFile, mkdtemp, rm } from "node:fs/promises"
import { randomUUID as uuid } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
const require = createRequire(import.meta.url)
const { default: EmbeddedPostgres } = await import(require.resolve("embedded-postgres"))
const { Client } = require("pg")

test("Postgres serializes concurrent reservations, revocation and lease turnover", async t => {
  const dir = await mkdtemp("/tmp/dock-cap-")
  const password = uuid()
  const pg = new EmbeddedPostgres({
    databaseDir:dir+"/db", user:"postgres", password, authMethod:"scram-sha-256", port:55830,
    persistent:false, autoRehydrateSymlinks:true, postgresFlags:["-h","","-k",dir], onLog:()=>{},
  })
  const clients=[]
  t.after(async()=>{
    await Promise.all(clients.map(c=>c.end()))
    await pg.stop()
    await rm(dir,{recursive:true,force:true})
  })
  await pg.initialise()
  await pg.start()
  async function open(){
    const client=new Client({host:dir,port:55830,user:"postgres",database:"postgres",password})
    await client.connect()
    clients.push(client)
    await client.query("set statement_timeout='6s'")
    return client
  }
  const root=await open(), a=await open(), b=await open()
  await root.query(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select current_setting('request.jwt.claim.sub')::uuid$$;
    create function auth.email() returns text language sql stable as $$select 'owner@example.invalid'::text$$;
    grant usage on schema auth to authenticated;
    alter default privileges in schema public grant all on tables to authenticated,anon,service_role;`)
  const apply=async name=>root.query(await readFile(new URL("../db/migrations/"+name+".sql",import.meta.url),"utf8"))
  for(const name of ["0001_tenancy","0005_task_queue","0015_run_actor","0018_workspace_google_and_paybox"]) await apply(name)
  // Reproduce 0022 member writes without installing all unrelated project tables.
  await root.query(`create table workspace_members(workspace_id uuid,user_id uuid,role text);
    create policy allow_member on task_runs for all to authenticated using(true) with check(true);`)
  await apply("0032_paybox_budgets")
  const [owner,workspace,connection,run,other,second] = Array.from({length:6},()=>uuid())
  await root.query(`insert into auth.users values ('${owner}');
    insert into users(id,email) values ('${owner}','owner@example.invalid');
    insert into workspaces(id,owner_id) values ('${workspace}','${owner}');
    insert into workspace_members values ('${workspace}','${owner}','owner'),('${workspace}','${other}','member');
    insert into workspace_paybox_connections(id,workspace_id,owner_id,wallet_credential_id,wallet_address,network,encrypted_oauth)
    values ('${connection}','${workspace}','${owner}','fake','synthetic','devnet','dummy');`)
  const auth = async user => root.query("reset role;set role authenticated;set request.jwt.claim.sub='"+user+"'")
  const enqueue = id=>root.query("insert into task_runs(id,workspace_id,owner_id,acting_as,agent_key,budget_cents,paybox_eligible) values($1,$2,$3,$3,'vic',5,true)",[id,workspace,owner])
  const scope = "a".repeat(64)
  await auth(owner)
  await enqueue(run)
  await enqueue(second)
  await root.query("select authorize_paybox_budget($1,$3,'vic',$2,'devnet','synthetic',1000,900,now()+interval '1 hour')",[workspace,scope,connection])
  const forged=uuid()
  await auth(other)
  await enqueue(forged)
  await root.query("update task_runs set status='running',paybox_eligible=true where id=$1",[forged])
  await root.query(`reset role;
    update task_runs set status='running',attempts=1,lease_owner='worker',lease_until=now()+interval '1 hour';
    insert into task_run_events(run_id,kind,data) select id,'started','{"worker":"worker","attempt":1}' from task_runs;`)
  for(const c of [a,b]) await c.query("set role service_role")
  const claim=(client,id,key,send=false)=>client.query(
    "select claim_paybox_budget($1,$2,$3,$4,'vic',$5,'devnet','synthetic',$6,800,$7) as result",
    [workspace,owner,connection,id,scope,key.repeat(64),send])
  await assert.rejects(claim(a,forged,"e"),{code:"42501"})
  async function blocked(pending) {
    const rejected=assert.rejects(pending,{code:"42501"})
    for(let i=0;i<100;i++){
      if ((await a.query("select cardinality(pg_blocking_pids($1)) n",[b.processID])).rows[0].n) {
        await a.query("commit")
        await rejected
        return
      }
      await delay(10)
    }
    assert.fail("Expected a blocked concurrent session")
  }
  await a.query("begin")
  assert.equal((await claim(a,run,"b")).rows[0].result.fresh,true)
  await blocked(claim(b,second,"c"))
  await a.query("begin")
  await a.query("update task_runs set attempts=2,lease_owner='next' where id=$1",[run])
  await a.query("insert into task_run_events(run_id,kind,data) values($1,'started',$2)",[run,{worker:"next",attempt:2}])
  await blocked(claim(b,run,"b",true))
  await a.query("reset role;set role authenticated; set request.jwt.claim.sub='"+owner+"';begin")
  await a.query("select revoke_paybox_budget($1)",[workspace])
  await blocked(claim(b,second,"d"))
})
