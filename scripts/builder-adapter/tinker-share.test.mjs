import test from "node:test"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { prepare, owner, workspace, peer, other } from "./chief-fixture.mjs"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"

// Exercise real owner and public reads, access checks, RLS and migration on loopback.
// Only identity, roster and unrelated execution dependencies are stubbed.
const lab = globalThis.tinkerLab = { workspace, user: owner }
const stubs = {
  "@/lib/tenancy": `
    import { createHash } from "node:crypto"
    const lab = globalThis.tinkerLab
    export const hashToken = text => createHash("sha256").update(text).digest("hex")
    export const adminClient = () => lab.admin
    export const sessionClient = async () => lab.session("authenticated",lab.user)
    export const currentUser = async () => ({id:lab.user})
    export const resolveUserWorkspace = async () => ({workspaceId:lab.workspace})
  `,
  "@/lib/briefs-store": "export const loadRoster = async () => [{key:'chief'}]",
  "@/lib/briefs": "export const pickChief = roster => roster[0]",
  "../queue": "export const enqueueRun = null, tinkerApprovalId = null",
  "../inference": "export const resolveModelRef = null",
  "../route-preview": "export const SHIPYARD_AUTO_MODEL = null",
  "../briefs-store": "export const loadRoster = null",
  "./delegate": "export const codingAgent = null",
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/")) return next(new URL("../../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    if (id === "./contract") return next("./contract.ts", ctx)
    return next(id, ctx)
  },
})
const { POST } = await import("../../app/tinker/share/route.ts")
const { readSharedTinker } = await import("../../lib/tinker/share.ts")
const hash = text => createHash("sha256").update(text).digest("hex")
const origin = "https://dock.invalid"
const conversationId = randomUUID(), runId = randomUUID()
const scope = hash(JSON.stringify(["tinker:v1",workspace,owner,conversationId,null]))
const html = '<!doctype html><html><body>🏁<script>let count=0</script></body></html>'
const card = { id:randomUUID(), kind:"html", html, runId, appState:'{"count":99}', trackerState:'["secret"]' }
const snapshot = { items:[card,{kind:"note",text:"private"}], lines:[] }

async function setup(db) {
  await prepare(db)
  await db.query("create table auth.users (id uuid primary key); insert into auth.users select id from users")
  for (const file of ["20261223_tinker_boards","20270101_tinker_shares"])
    await db.query(readFileSync(new URL("../../supabase/migrations/" + file + ".sql",import.meta.url),"utf8"))
  await db.query("grant select on workspaces, conversations, task_runs to service_role")
  await db.query("insert into conversations(id, workspace_id, owner_id) values ($1,$2,$3)", [conversationId,workspace,owner])
  await db.query("insert into tinker_boards values ($1,$2,$3,1,$4)", [conversationId,workspace,owner,snapshot])
  await db.query(`insert into task_runs(id, workspace_id, owner_id, payload, output, status)
    values ($1,$2,$3,$4,$5,'succeeded')`, [runId,workspace,owner,{prompt:"private",tinker:{version:1,chief:"chief",parentRunId:null}},html])
}

async function post(action, extra={}, status=200, headers={}) {
  const response = await POST(new Request(origin + "/tinker/share",{
    method:"POST", headers:{origin,"x-tinker":"1","content-type":"application/json",...headers},
    body:JSON.stringify({action,scope,conversationId,runId,hash:hash(html),...extra}),
  }))
  assert.equal(response.status,status,action + " " + JSON.stringify(Object.keys(extra)))
  if (status === 200) {
    assert.match(response.headers.get("cache-control"),/no-store/)
    return response.json()
  }
}

test("Tinker share requires explicit owner intent, pins one version, rotates and revokes", async t => {
  process.env.DOCK_TINKER_QUEUE = "1"
  process.env.DOCK_TINKER_WORKSPACE = workspace
  const root = mkdtempSync("/tmp/tinker-share-")
  const { db, session } = await startPostgrest(await cluster(root,t), t, setup)
  t.after(() => rmSync(root,{recursive:true,force:true}))
  lab.session = session
  lab.admin = session("service_role",owner)
  const save = async items => {
    const result = await lab.admin.from("tinker_boards").update({snapshot:{...snapshot,items}}).eq("conversation_id",conversationId)
    assert.ifError(result.error)
  }
  const confirm = {confirm:true}
  await post("create",confirm,403,{origin:"https://other.invalid"})
  await post("create",confirm,403,{"x-tinker":"0"})
  await post("create",{...confirm,scope:hash("old")},403)
  lab.user = peer
  await post("create",confirm,401)
  lab.user = owner
  await post("create",{},400)
  await post("create",{...confirm,html},400)
  await post("create",{...confirm,hash:hash("wrong")},409)
  await save([card,{...card,id:randomUUID()}])
  await post("create",confirm,409)
  await save(snapshot.items)
  assert.deepEqual(await post("status"),{active:false})
  const link = await post("create",confirm)
  const { token, ...status } = link
  assert.match(token,/^[0-9a-f]{64}$/)
  assert.ok(Math.abs(Date.parse(status.expiresAt)-Date.now()-604800000)<10000)
  assert.deepEqual(await post("status"),status)
  const row = (await db.query("select * from tinker_shares")).rows[0]
  assert.equal(row.token_hash,hash(JSON.stringify(["tinker-share:v1",origin,token])))
  for (const secret of [token,html,"private","secret","count"]) assert.ok(!JSON.stringify(row).includes(secret))
  for (const role of ["anon","authenticated"]) {
    const client = session(role,owner)
    assert.equal((await client.from("tinker_shares").select()).error?.code,"42501")
    assert.equal((await client.from("tinker_shares").delete().eq("share_id",row.share_id)).error?.code,"42501")
  }
  assert.equal(await readSharedTinker(token,origin),html)
  assert.equal(await readSharedTinker(token+"0",origin),null)
  assert.equal(await readSharedTinker(token,"https://preview.dock.invalid"),null)
  assert.equal(await readSharedTinker(token,"http://dock.invalid"),null)
  assert.equal(await readSharedTinker(token,"https://dock.invalid:8000"),null)
  assert.equal(await readSharedTinker(token,origin+"/"),null)
  process.env.DOCK_TINKER_WORKSPACE = other
  assert.equal(await readSharedTinker(token,origin),null)
  process.env.DOCK_TINKER_WORKSPACE = workspace
  for (const table of ["workspaces","conversations","task_runs"]) {
    await db.query("update "+table+" set owner_id=$1",[peer])
    assert.equal(await readSharedTinker(token,origin),null)
    await db.query("update "+table+" set owner_id=$1",[owner])
  }
  await save([{...card,appState:"{}"}, {...card,id:randomUUID(),runId:randomUUID()}])
  assert.equal(await readSharedTinker(token,origin),html)
  await post("create",confirm,409)
  const rotated = await post("create",{...confirm,shareId:status.shareId})
  await post("revoke",{shareId:status.shareId},409)
  assert.equal(await readSharedTinker(token,origin),null)
  assert.equal(await readSharedTinker(rotated.token,origin),html)
  await db.query("update task_runs set output=$1",[html.replace("count=0","count=4")])
  assert.equal(await readSharedTinker(rotated.token,origin),null)
  assert.deepEqual(await post("revoke",{shareId:rotated.shareId}),{active:false})
  await db.query("update task_runs set output=$1",[html])
  assert.equal(await readSharedTinker(rotated.token,origin),null)
  const expiring = await post("create",confirm)
  await db.query("update tinker_shares set created_at=now()-interval '169 hours',expires_at=now()-interval '1 hour'")
  assert.equal(await readSharedTinker(expiring.token,origin),null)
  assert.deepEqual(await post("status"),{active:false})
  const last = await post("create",confirm)
  await save([])
  assert.equal(await readSharedTinker(last.token,origin),null)
  await save(snapshot.items)
  assert.equal(await readSharedTinker(last.token,origin),null)
  assert.deepEqual(await post("status"),{active:false})
})
