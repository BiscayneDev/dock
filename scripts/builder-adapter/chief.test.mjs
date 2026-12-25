import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { registerHooks } from "node:module"
import { prepare, owner, workspace, peer, outsider, other, projects } from "./chief-fixture.mjs"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { benchmark, syntheticDraft } from "../../lib/factory/benchmark.ts"
import { turnProposal } from "../../lib/chief-turn.ts"
import { delivery, fence, nextId } from "../../lib/artifact-thread.ts"

// Real route, stores, Supabase client, PostgREST and RLS. Stub only identity resolution,
// inference and external boundaries. No project credentials or hosted database.
const fixture = globalThis.chiefFixture = { calls: 0 }
const stubs = {
  "@/lib/tenancy": `
    export const sessionClient = async () => globalThis.chiefFixture.client
    export const currentUser = async () => ({id:globalThis.chiefFixture.user})
    export const resolveUserWorkspace = async () => ({workspaceId:globalThis.chiefFixture.workspace,role:"owner"})
  `,
  "@/lib/revise-artifact": `export const reviseArtifact = async (_ctx, source, note) =>
    globalThis.chiefFixture.revise(source, note)`,
  "@/lib/conversations": `
    export const getConversation = async () => null
    export const listConversations = async () => []
    export const deleteConversation = () => { throw Error("No legacy writes") }
    export const updateConversation = deleteConversation
  `,
  "@/lib/queue": 'export const getRun = null, ensureTerminalEvent = null, enqueueRun = () => { throw Error("No run before approval") }',
  "@/lib/inference": 'export const resolveModelRef = () => { throw Error("No model before approval") }',
}
registerHooks({
  resolve(id, ctx, next) {
    if (id === "next/server") return next("next/server.js", ctx)
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/")) return next(new URL("../../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
const store = await import("../../lib/assistant-store.ts")
const { GET, POST } = await import("../../app/api/inbox/artifacts/[id]/route.ts")
const { GET: thread, PATCH } = await import("../../app/api/conversations/[id]/route.ts")
const { GET: list } = await import("../../app/api/inbox/artifacts/route.ts")
const { createBriefs } = await import("../../lib/briefs-store.ts")

const origin = "https://dock.invalid"
async function request(id, edit, suffix = "") {
  const endpoint = origin + "/api/inbox/artifacts/" + id + suffix
  const req = new Request(endpoint, edit && {
    method:"POST", headers: {origin,"content-type":"application/json"}, body: JSON.stringify(edit),
  })
  return (edit ? POST : GET)(req, {params:Promise.resolve({id})})
}

// The fake provider sees only the synthetic source and returns a deterministic revision.
function documentFor(index, revised) {
  return "<!doctype html><html><head><title>Pipeline</title></head><body><pre>" +
    JSON.stringify(syntheticDraft(revised,index)) + "</pre></body></html>"
}

test("Chief partnership pipeline persists versions, reloads scoped history and survives lost acknowledgements", async t => {
  const root = mkdtempSync("/tmp/dock-chief-")
  const pg = await cluster(root,t)
  const {db, session} = await startPostgrest(pg,t,prepare)
  t.after(() => rmSync(root, {recursive:true,force:true}))
  async function login(user = owner, active = workspace) {
    Object.assign(fixture, {user,workspace:active,client:session("authenticated",user)})
    return store.assistantContext()
  }
  const {suite} = benchmark()
  const ctx = await login()
  const threads = []
  for (const [index, projectId] of projects.entries()) {
    const conversation = await store.createAssistantConversation(ctx, {projectId})
    const draft = delivery("Draft", [{ title:"Pipeline", html:documentFor(index,false) }])
    const id = draft.id
    threads.push({projectId,conversationId:conversation.id,id})
    await store.appendAssistantMessage(ctx,conversation.id,{
      role:"assistant", agent:"vic", content:fence(draft),
      meta:{artifactId:id,artifactTitle:draft.title,artifactVersion:1,projectId},
    })
    const edit = {version:1,note:suite.prompts[1]}
    fixture.revise = (source, note) => {
      fixture.calls++
      assert.equal(source,draft.html)
      assert.equal(note,edit.note)
      return documentFor(index,true)
    }
    for (const [user,active] of [[peer,workspace],[outsider,workspace],[owner,other]]) {
      await login(user, active)
      assert.equal((await request(id)).status,404)
      assert.equal((await request(id,undefined,"?version=1")).status,404)
      assert.equal((await request(id,edit)).status,404)
      assert.deepEqual(await (await list()).json(),[])
    }
    await login()
    assert.equal((await request(id,{...edit,projectId:projects[1-index]})).status,400)
    // Discard the successful body, reconnect with a new session and replay the old POST.
    assert.equal((await request(id,edit)).status,200)
    const reopened = await login()
    assert.equal((await request(id,edit)).status,409)
    assert.equal(fixture.calls,index+1)
    const state = await (await request(id)).json()
    assert.equal(state.id,id)
    assert.equal(state.version,2)
    assert.deepEqual(state.history.map(h=>h.version),[2,1])
    assert.equal(state.html,documentFor(index,true))
    const model = JSON.parse(state.html.split("<pre>")[1].split("</pre>")[0])
    const expected = suite.cases[index]
    assert.equal(model.forecast,expected.forecast)
    assert.deepEqual(model.sorted,expected.sorted)
    assert.deepEqual(model.filter,expected.leads)
    assert.deepEqual(model.flags,expected.flags)
    assert.deepEqual(model.dates,expected.deals.map(d=>d[4]))
    const original = await request(id,undefined,"?version=1")
    assert.equal(original.headers.get("cache-control"),"private, no-store")
    const snapshot = await original.json()
    assert.deepEqual([snapshot.id,snapshot.version,snapshot.html],[id,1,draft.html])
    assert.equal((await request(id,undefined,"?version=3")).status,404)
    for (const query of ["", "1.0", "1e0", "1&version=2", "0", "9007199254740993"]) {
      assert.equal((await request(id,undefined,"?version="+query)).status,400)
    }
    assert.equal(fixture.calls,index+1)
    const messages = await store.listAssistantMessages(reopened,conversation.id)
    assert.deepEqual(messages.map(m=>[m.meta.projectId,m.meta.artifactId,m.meta.artifactVersion]),[[projectId,id,1],[projectId,id,2]])
    assert.equal(messages[1].id,nextId(draft))
  }
  await t.test("an active workspace switch blocks cross-workspace conversation recovery", async () => {
    const otherContext = await login(owner,other)
    assert.equal(await store.getAssistantConversation(otherContext,threads[0].conversationId),null)
  })

  await t.test("one proposed follow-up after interruption, racing duplicate sends and a new session", async () => {
    const {projectId,conversationId} = threads[0]
    const scope = {ownerId:owner,workspaceId:workspace}
    const requestId = randomUUID()
    const turnBriefId = turnProposal(ctx,conversationId,projectId,requestId)
    await store.appendAssistantMessage(ctx,conversationId,{
      id:requestId,role:"user",agent:"vic",content:"Stage one specialist task for the overdue partnerships",
      meta:{mayPropose:true,turnOwner:owner,projectId},
    })
    const goal = "Draft an unsent follow-up for Fir and Elm"
    const input = {
      projectId, conversationId, turnBriefId, defaultAgentKey:"vic",
      proposals:[{goal,context:"Partnership pipeline v2",deliverables:["Draft only"],riskFlags:[],budgetCents:40,
        assignments:[{agentKey:"growth",prompt:goal,skills:[]}]}],
    }
    // Force the second HTTP transaction to fail after project_briefs has committed.
    await db.query("revoke insert on ledger_entries from authenticated")
    await assert.rejects(createBriefs(ctx.supabase,scope,input),/ledger/)
    assert.deepEqual((await db.query("select id,state,run_id from project_briefs")).rows,
      [{id:turnBriefId,state:"proposed",run_id:null}])
    assert.equal((await db.query("select * from ledger_entries")).rowCount,0)
    await db.query("grant insert on ledger_entries to authenticated")
    const stage = () => createBriefs(session("authenticated",owner),scope,input)
    const replies = await Promise.all([stage(),stage()])
    for (const [brief] of replies) {
      assert.equal(brief.id,turnBriefId)
      assert.equal(brief.projectId,projectId)
      assert.equal(brief.conversationId,conversationId)
      assert.equal(brief.state,"proposed")
    }
    await stage()
    await login()
    const conversationUrl = origin + "/api/conversations/" + conversationId
    const detail = await (await thread(new Request(conversationUrl),{params:Promise.resolve({id:conversationId})})).json()
    assert.deepEqual(detail.messages.flatMap(m=>m.meta?.briefIds ?? []),[turnBriefId])
    assert.equal(detail.messages.at(-1).meta.recovered,true)
    assert.equal((await store.listAssistantMessages(ctx,conversationId)).length,3)
    for(const [actor,change] of [[{ownerId:peer},{}],[{workspaceId:other},{}],
      [{},{conversationId:threads[1].conversationId}],[{},{projectId:projects[1]}]]) {
      await assert.rejects(createBriefs(session("authenticated",actor.ownerId ?? owner),
        {...scope,...actor},{...input,...change}))
    }
    assert.deepEqual((await db.query("select id,state,run_id from project_briefs")).rows,
      [{id:turnBriefId,state:"proposed",run_id:null}])
    assert.deepEqual((await db.query("select brief_id,kind,cost_cents from ledger_entries")).rows,
      [{brief_id:turnBriefId,kind:"brief_proposed",cost_cents:null}])
    await db.query("update project_briefs set state='cancelled' where id=$1",[turnBriefId])
    const closed = await (await thread(new Request(conversationUrl),{params:Promise.resolve({id:conversationId})})).json()
    assert.deepEqual(closed.messages.at(-1).meta.briefIds,[turnBriefId])
    assert.match(closed.messages.at(-1).text,/already decided/)
    assert.equal((await db.query("select state from project_briefs where id=$1",[turnBriefId])).rows[0].state,"cancelled")
    assert.equal((await db.query("select * from ledger_entries")).rowCount,1)
    assert.equal((await db.query("select * from task_runs")).rowCount,0)
  })

  await t.test("moving a conversation cannot surface an artifact from its previous project", async () => {
    const {conversationId,id} = threads[0]
    const ownerContext = await login()
    const patch = (body, target = conversationId) => PATCH(new Request(origin + "/api/conversations/" + target,{
      method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(body),
    }), {params:Promise.resolve({id:target})})
    assert.equal((await patch({title:"Partnerships renamed"})).status,200)
    assert.equal((await patch({projectId:projects[0]})).status,200)
    assert.equal((await patch({projectId:projects[1]})).status,409)
    assert.equal((await patch({projectId:null})).status,409)
    assert.equal((await request(id)).status,200)

    // Also protect already-moved rows in older databases. Moving back restores access.
    await store.updateAssistantConversation(ownerContext,conversationId,{projectId:projects[1]})
    assert.equal((await request(id)).status,404)
    assert.equal((await request(id,undefined,"?version=1")).status,404)
    assert.equal((await request(id,{version:2,note:"Wrong project"})).status,404)
    assert.deepEqual((await (await list()).json()).map(item=>item.id),[threads[1].id])
    assert.equal((await patch({projectId:projects[0]})).status,200)
    assert.equal((await (await request(id)).json()).version,2)

    // Unversioned conversations still move normally. No-project drafts are also bound.
    const plain = await store.createAssistantConversation(ownerContext, {projectId:projects[0]})
    assert.equal((await patch({projectId:null}, plain.id)).status,200)
    const unassigned = delivery("Draft", [{title:"Personal note",html:"<main>Unassigned note</main>"}])
    await store.appendAssistantMessage(ownerContext,plain.id,{
      role:"assistant",agent:"vic",content:fence(unassigned),
      meta:{projectId:null,artifactId:unassigned.id,artifactTitle:unassigned.title,artifactVersion:1},
    })
    assert.equal((await patch({projectId:projects[1]}, plain.id)).status,409)
    assert.equal((await request(unassigned.id)).status,200)
  })
})
