import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync,readFileSync,rmSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { cluster } from "./postgres.mjs"
import { prepare } from "./chief-fixture.mjs"
import { inventory,reconcile,catalogIssues,catalogQuery } from "./staging-preflight.mjs"

const repo=inventory()
const history=repo.files.filter(f=>f.version)
const run = input => JSON.parse(execFileSync(process.execPath,[
  fileURLToPath(new URL("./staging-preflight.mjs",import.meta.url)),...(input?["--stdin"]:[])
], {input:JSON.stringify(input)}))

test("offline CLI enumerates both roots and holds without any evidence",()=>{
  const report=run()
  assert.equal(report.decision,"HOLD")
  assert.ok(report.issues.length>=44)
  assert.deepEqual(report.conflicts,["0008","0009"])
  assert.ok(report.gaps.includes("0019"))
  assert.deepEqual(report.identical,[["db/migrations/0033_github_knowledge_sync.sql",
    "supabase/migrations/20261224_github_knowledge_sync.sql"]])
  assert.ok(report.excluded.includes("db/pilots/specialist-v1.sql"))
  assert.ok(report.excluded.includes("db/experimental/helper-dispatch.sql"))
  assert.deepEqual(report.catalogIssues,["missing catalog"])
  assert.equal(repo.claimHash,"7317902359b4c69c09d98cf2d2cbd3284178c9eff1730a76b1b29e05a6be7d0f")
})

test("track aliases separately, reject prefix-only, drift, duplicate and injected pilot entries without echoing target details",()=>{
  const alias=history.find(f=>f.version==="20261224")
  const a=run({history:history.filter(f=>f!==alias)})
  assert.deepEqual(a.aliases,[alias.path])
  assert.deepEqual(a.issues,[])
  const b=run({history:[...history.slice(1),history[1],{path:"private-sentinel"},repo.files.find(f=>!f.version),
    {...history[0],sha256:"wrong"}]})
  assert.ok(b.issues.includes("target-only or excluded rows: 2"))
  assert.ok(b.issues.includes("digest mismatch "+history[0].path))
  assert.ok(b.issues.includes("duplicate entry "+history[1].path))
  assert.ok(!JSON.stringify(b).includes("private-sentinel"))
  assert.ok(reconcile(repo,{history:[{version:"0008"}]}).issues.filter(x=>x.includes("0008")).length===2)
})

test("preview success or post-response approval never proves a scheduler",()=>{
  const scope={project:"synthetic",database:"disposable",isolated:true}
  const approval={...scope,deployment:repo.commit,worker:repo.commit,runner:"after",environment:"isolated-staging"}
  const scheduled={...approval,runner:"cron",schedulerObserved:true,schedule:"* * * * *"}
  const check = override=>reconcile(repo,{...scope,approval,scheduled,...override})
  assert.equal(check().decision,"HOLD")
  assert.equal(check().lanes.scheduled,"consistent supplied metadata")
  for(const change of [{worker:"old"},{deployment:"other"},{environment:"preview"},{database:"wrong"},
    {project:"other"},{schedule:""},{runner:"after"},{schedulerObserved:false}]){
    const result=check({scheduled:{...scheduled,...change}})
    assert.equal(result.lanes.approval,"consistent supplied metadata")
    assert.equal(result.lanes.scheduled,"missing or inconsistent")
  }
  assert.equal(check({isolated:false}).lanes.approval,"missing or inconsistent")
  assert.equal(check({scheduled:null}).lanes.scheduled,"missing or inconsistent")
})

test("loopback-only catalog read detects claim body, inherited grants, policy and RLS drift",async t=>{
  const dir=mkdtempSync("/tmp/dock-catalog-")
  const {db}=await cluster(dir,t)
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const sql=file=>readFileSync(new URL("../../db/migrations/"+file+".sql",import.meta.url),"utf8")
  await prepare(db)
  const policies=sql("0022_workspace_members")
  for(const [a,b] of [["-- task_runs\n","-- devices\n"],["-- task_run_events:","-- messages:"]]){
    const start=policies.indexOf(a),end=policies.indexOf(b,start)
    assert.ok(start>=0 && end>start)
    await db.query(policies.slice(start,end))
  }
  async function inspect(){
    await db.query("begin read only")
    try {
      const {rows}=await db.query(catalogQuery)
      return catalogIssues(repo,rows[0])
    }finally{await db.query("rollback")}
  }
  assert.ok((await inspect()).includes("definition"))
  await db.query(sql("0021_dag_claim_readiness"))
  assert.deepEqual(await inspect(),[])
  await db.query("create role stale_grant; grant execute on function public.claim_task_run(text,integer) to stale_grant; grant stale_grant to authenticated")
  assert.deepEqual(await inspect(),["grants"])
  await db.query("drop policy task_runs_update_member on task_runs; alter table task_runs disable row level security")
  assert.deepEqual(await inspect(),["grants","rls","policyNames"])
})
