// Offline comparison only. Accept a redacted evidence object on stdin or no
// target at all. Never discover credentials, invoke RPCs or query an app URL.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const git = (...args) => execFileSync("git", args, { cwd: root })
const hash = value => createHash("sha256").update(value).digest("hex")
export function inventory() {
  const commit = git("rev-parse", "HEAD").toString().trim()
  const paths = git("ls-tree","-r","--name-only",commit,"db","supabase").toString().split("\n")
  const files = paths.filter(p=>p.endsWith(".sql")).map(path=>{
    const sql = git("show",commit+":"+path)
    const version = /^(?:db|supabase)\/migrations\/(\d+)_/.exec(path)?.[1] ?? null
    return {path,version,sha256:hash(sql)}
  })
  const body = git("show",commit+":db/migrations/0021_dag_claim_readiness.sql").toString().split("$$")[1]
  return {commit,files,claimHash:hash(body)}
}

// Selects metadata only. Use only inside the disposable fixture. Hash the
// actual stored source rather than the formatted CREATE FUNCTION wrapper.
export const catalogQuery = `
select current_setting('transaction_read_only')='on' as readonly,
 (select count(*)::int from pg_proc where pronamespace='public'::regnamespace and proname='claim_task_run') as overloads,
 encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') as body,
 p.prosecdef as definer, p.proconfig as settings, p.proretset and p.prorettype='public.task_runs'::regtype as returns_runs,
 pg_get_expr(p.proargdefaults,0) as lease_default,
 has_function_privilege('service_role',p.oid,'execute') as service,
 has_function_privilege('authenticated',p.oid,'execute') as member,
 has_function_privilege('anon',p.oid,'execute') as anonymous,
 exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.privilege_type='EXECUTE' and a.grantee not in (p.proowner,'service_role'::regrole)) as extra_grant,
 (select jsonb_agg(c.relname order by c.relname) from pg_class c where c.relnamespace='public'::regnamespace
    and c.relrowsecurity and c.relname in ('task_runs','conversations','project_briefs','ledger_entries','messages','task_run_events')) as rls,
 (select jsonb_agg(policyname order by policyname) from pg_policies where schemaname='public'
    and tablename in ('task_runs','conversations','project_briefs','ledger_entries','messages','task_run_events')) as policies,
 exists(select from information_schema.columns where table_schema='public' and column_name in ('specialist_fence','builder_fence')) as fences
from pg_proc p where p.oid=to_regprocedure('public.claim_task_run(text,integer)')`

const tables=["conversations","ledger_entries","messages","project_briefs","task_run_events","task_runs"]
const expectedPolicies = tables.flatMap(table=>{
  const actions = table==="task_run_events" ? ["select"] : table==="ledger_entries" ? ["select","insert"]
    : table==="messages" ? ["select","insert","update"] : ["select","insert","update","delete"]
  return actions.map(action=>table+"_"+action+"_member")
}).sort()
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export function catalogIssues(expected, c) {
  if(!c)return ["missing catalog"]
  const checks={
    readonly:c.readonly===true,
    definition:c.body===expected.claimHash && c.overloads===1 && c.returns_runs===true && c.lease_default==="120",
    execution:c.definer===true && same(c.settings,["search_path=public"]),
    grants:c.service===true && c.member===false && c.anonymous===false && c.extra_grant===false,
    rls:same(c.rls,tables),
    policyNames:same(c.policies,expectedPolicies),
    baseline:c.fences===false
  }
  return Object.keys(checks).filter(k=>!checks[k])
}

export function reconcile(repo,evidence={}) {
  const {files,commit}=repo
  const migrations=files.filter(f=>f.version)
  const history=Array.isArray(evidence.history)?evidence.history:[]
  const issues=[]
  const aliases=[]
  for(const file of migrations){
    const rows=history.filter(h=>h?.path===file.path)
    if(rows.length>1)issues.push("duplicate entry "+file.path)
    else if(rows.length===1){
      if(rows[0].sha256!==file.sha256)issues.push("digest mismatch "+file.path)
    }else if(migrations.some(f=>f.sha256===file.sha256 && history.some(h=>h?.path===f.path && h.sha256===f.sha256))){
      aliases.push(file.path)
    }else issues.push("unmatched "+file.path)
  }
  // Never echo input paths, identifiers, SQL or connection strings from stdin.
  const unknown=history.filter(h=>!migrations.some(f=>f.path===h?.path)).length
  if(unknown)issues.push("target-only or excluded rows: "+unknown)
  const conflicts=[...new Set(migrations.filter(f=>migrations.some(g=>g.path!==f.path && g.version===f.version)).map(f=>f.version))]
  const byDigest = Map.groupBy(migrations, file=>file.sha256)
  const identical = [...byDigest.values()].filter(group=>group.length>1).map(group=>group.map(f=>f.path))
  const numbered = migrations.filter(f=>f.path.startsWith("db/migrations/")).map(f=>Number(f.version))
  const gaps = []
  for(let n=1;n<Math.max(...numbered) && n<10000;n++)if(!numbered.includes(n))gaps.push(String(n).padStart(4,"0"))
  const lanes={}
  for(const name of ["approval","scheduled"]){
    const lane=evidence[name]
    const valid = evidence.isolated===true &&
      [evidence.project,evidence.database].every(v=>typeof v==="string" && v.trim().length>0) &&
      lane?.project===evidence.project && lane.database===evidence.database &&
      lane.deployment===commit && lane.worker===commit && lane.environment==="isolated-staging" &&
      lane.runner===(name==="approval"?"after":"cron") &&
      (name!=="scheduled" || lane.schedule==="* * * * *" && lane.schedulerObserved===true)
    lanes[name]=valid?"consistent supplied metadata":"missing or inconsistent"
  }
  return {commit,decision:"HOLD",lanes,conflicts,gaps,identical,aliases,issues,
    catalogIssues:catalogIssues(repo,evidence.catalog),excluded:files.filter(f=>!f.version).map(f=>f.path),
    manualReview:["isolation and deployment provenance","history aliases, gaps and manual changes",
      "owners, role inheritance, policy expressions and triggers","all direct lease writers and recovery"]}
}

if(import.meta.main){
  const mode=process.argv[2]
  if(process.argv.length>3 || (mode && mode!=="--stdin"))throw Error("Usage: node staging-preflight.mjs [--stdin]")
  let input={}
  if(mode){
    try { input=JSON.parse(readFileSync(0,"utf8")) } catch { throw Error("Expected a redacted JSON object") }
    if(!input || Array.isArray(input) || typeof input!=="object")throw Error("Expected a redacted JSON object")
  }
  console.log(JSON.stringify(reconcile(inventory(),input),null,2))
}
