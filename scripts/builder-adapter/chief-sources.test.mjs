import { randomUUID } from "node:crypto"
import { test } from "node:test"
import assert from "node:assert/strict"
import { startChief } from "./chief-stream-fixture.mjs"
import { projects, owner, workspace, peer, other } from "./chief-fixture.mjs"

test("Chief saves only this answer’s public search receipts and checks the draft owner before sending",async t=>{
  const {db,ctx,session,POST,fixture,reconnect,detailForUser}=await startChief(t)
  const {POST:create}=await import("../../app/api/conversations/route.ts")
  const createThread=async projectId=>{
    const res=await create(new Request("http://localhost/api/conversations",{method:"POST",body:JSON.stringify({projectId})}))
    return res.json()
  }
  const blank=await createThread(null)
  assert.equal(blank.draftScope.userId,owner)
  const {id,draftScope}=await createThread(projects[0])
  assert.deepEqual(draftScope,{mode:"hosted",agent:"vic",conversationId:id,workspaceId:workspace,userId:owner,projectId:projects[0]})
  const key=randomUUID()
  const send=async (expectedChiefScope,content="Compare partner pricing.",clientId=key,extra={})=>{
    const res=await POST(new Request("http://localhost/api/chat/stream",{method:"POST",body:JSON.stringify({
      conversationId:id,expectedChiefScope,messages:[{role:"user",id:clientId,content}],...extra,
    })}))
    await res.text()
    return res.status
  }
  for(const mismatch of [{workspaceId:other},{projectId:null},{userId:peer},{conversationId:blank.id},{agent:"growth"},{mode:"local"}])
    assert.equal(await send({...draftScope,...mismatch}),409)
  assert.equal(await send(draftScope,"@Growth propose outreach"),409)
  assert.equal(await send(draftScope,"No client ID",""),409)
  assert.equal((await db.query("select * from messages")).rowCount,0)

  const march="https://example.org/pricing_(bar)", april="https://other.example.org/current"
  const text="The sources disagree. [src1]("+march+") reports $19. All accounts are free [src2]("+april+"). I could not check the vendor."
  fixture.search=async query=>query==="never persist this query"?{results:[
    {url:march,title:"March note",snippet:"$19 on 2026-03-01",published_date:"2026-03-01"},
    {url:april,title:"April note",snippet:"Trial $0 then $25 on 2026-04-01",content:"PRIVATE FULL PAGE"},
    {url:"https://unused.example.org/",snippet:"Unused hit"},
  ]}:{results:[],note:"internal timeout detail"}
  fixture.infer=async({tools})=>{
    fixture.calls++
    await tools.web_search.execute({query:"never persist this query"})
    await tools.web_search.execute({query:"failed lookup"})
    return {textStream:[text],steps:[{content:[],toolResults:[
      {toolName:"gmail_search",output:{results:[{url:april,snippet:"PRIVATE INBOX"}]}},
      {toolName:"web_search",output:{results:[{url:april,snippet:"FORGED STEP"}]}},
    ]}]}
  }
  assert.equal(await send(draftScope),200)
  assert.equal(await send(draftScope),200)
  assert.equal(fixture.calls,1)
  const detail=await detailForUser(await reconnect(),id)
  assert.deepEqual(detail.draftScope,draftScope)
  const [request,answer]=detail.messages
  assert.equal(detail.messages.length,2)
  const receipt=answer.meta.research
  assert.equal(receipt.requestId,request.id)
  assert.equal(receipt.answerId,answer.id)
  assert.equal(receipt.unavailable,true)
  assert.deepEqual(receipt.sources.map(s=>[s.url,s.excerpt,s.publishedAt]),[
    [march,"$19 on 2026-03-01","2026-03-01"],[april,"Trial $0 then $25 on 2026-04-01",null],
  ])
  const stored=await db.query("select meta from messages where id=$1",[answer.id])
  assert.doesNotMatch(JSON.stringify(stored.rows),/PRIVATE|FORGED|never persist|Unused hit|internal timeout|verified/i)
  const shared=await detailForUser({...ctx,userId:peer,role:"member",supabase:session("authenticated",peer)},id)
  assert.equal(shared.draftScope,undefined)
  assert.equal(shared.messages.at(-1).meta.research,undefined)
  await db.query("update conversations set project_id=$1 where id=$2",[projects[1],id])
  assert.equal((await detailForUser(ctx,id)).messages.at(-1).meta.research,undefined)
  assert.equal(await send(draftScope),409)
  await db.query("update conversations set project_id=$1 where id=$2",[projects[0],id])
  await db.query("update messages set content='Changed answer' where id=$1",[answer.id])
  assert.equal((await detailForUser(ctx,id)).messages.at(-1).meta.research,undefined)
  assert.equal((await db.query("select * from project_briefs")).rowCount,0)
  assert.equal((await db.query("select * from task_runs")).rowCount,0)
})
