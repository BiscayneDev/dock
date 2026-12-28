import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { syntheticDraft, benchmark } from "../../lib/factory/benchmark.ts"
import { workspace, other, peer, projects } from "./chief-fixture.mjs"
import { startChief } from "./chief-stream-fixture.mjs"

test("Chief stream reopens a real pending brief after staging and before the answer is saved", async t => {
  const {fixture,store,detailForUser,POST,db,reconnect,ctx} = await startChief(t)
  const projectId = projects[0]
  const { id: conversationId } = await store.createAssistantConversation(ctx, { projectId })
  const unrelated = await store.createAssistantConversation(ctx, { projectId: projects[1] })
  const { suite } = benchmark()
  for (const [i, id] of [conversationId, unrelated.id].entries()) {
    await store.appendAssistantMessage(ctx, id, {
      role: "user", agent: "vic", content: JSON.stringify({ asOf: suite.today, deals: suite.cases[i].deals }),
    })
  }
  const send = async (content, id, options = {}) => {
    const response = await POST(new Request("http://localhost/api/chat/stream", {
      method: "POST", body: JSON.stringify({ conversationId, messages: [{ id, role: "user", content }], ...options }),
    }))
    return { status: response.status, body: await response.text() }
  }
  const delegate = "Stage one proposed brief for Growth to draft a follow-up for Fir. Do not send it."
  const proposal = { goal: "Draft an unsent follow-up for Fir", budgetCents: 5,
    assignments: [{ agentKey: "growth", prompt: "Draft the Fir follow-up without sending it." }] }
  const toolBlock = "```brief\n" + JSON.stringify({ ...proposal, deliverables: ["Draft"], budget_cents: 5,
    assignments: [{agent:"growth", prompt:proposal.assignments[0].prompt}] }) + "\n```"
  fixture.infer = async ({ message, tools, history }) => {
    fixture.calls++
    const evidence = JSON.parse(history[0].content)
    assert.equal(evidence.asOf, suite.today)
    assert.deepEqual(evidence.deals, suite.cases[0].deals)
    assert.doesNotMatch(JSON.stringify(history), /Pine|Yew|Ash/)
    assert.equal(tools.create_usdc_paylink, undefined)
    assert.equal(tools.tinker_update, undefined)
    assert.equal(tools.propose_x402_endpoint, undefined)
    let text = ""
    if (message === delegate) {
      assert.equal((await tools.stage_swarm_brief.execute(proposal)).ok, true)
    } else {
      assert.equal(tools.stage_swarm_brief, undefined)
      if (message.startsWith("Which")) {
        const names = evidence.deals.filter(row => (Date.parse(evidence.asOf) - Date.parse(row[4])) / 86400000 >= 14)
        text = "Stale: " + names.map(r => r[0]).join(", ")
      } else if (message === suite.prompts[0]) {
        text = '```html title="Pipeline"\n<!doctype html><html><body><pre>' +
          JSON.stringify(syntheticDraft(false)) + '</pre></body></html>\n```'
      } else text = toolBlock // a misbehaving model cannot override draft-only intent
    }
    return { textStream: [text], steps: [] }
  }
  assert.match((await send("Which partnerships need attention today?", "read")).body, /Stale: Fir, Elm/)
  await send("Read only. Stage a brief for Growth.", "read-only")
  await send("Draft a follow-up for Fir. Do not delegate, send or create tasks.", "draft")
  assert.equal((await db.query("select * from project_briefs")).rowCount, 0)
  assert.doesNotMatch((await send(suite.prompts[0], "pipeline")).body, /"type":"error"/)
  const published = await detailForUser(ctx, conversationId)
  const draft = published.messages.at(-1)
  assert.equal(draft.meta.artifactVersion, 1)
  assert.ok(draft.meta.artifactId)
  assert.doesNotMatch((await send(suite.prompts[0], "pipeline")).body, /"type":"error"/)
  assert.equal((await detailForUser(ctx, conversationId)).messages.at(-1).meta.artifactId, draft.meta.artifactId)
  // Fail after stage and ledger commits, before the assistant's INSERT.
  await db.query(`
    create function fail_answer() returns trigger language plpgsql as $$
    begin if new.role='assistant' then raise exception 'interrupt after stage'; end if; return new; end; $$;
    create trigger interrupt before insert on messages for each row execute function fail_answer();
  `)
  const interrupted = await send(delegate, "stage")
  assert.match(interrupted.body, /interrupt after stage/)
  await db.query("drop trigger interrupt on messages")
  const orphan = await detailForUser(await reconnect(), conversationId)
  const pending = orphan.messages.at(-1)
  assert.equal(pending.meta.recovered, true)
  const [brief] = (await db.query("select * from project_briefs")).rows
  assert.deepEqual(pending.meta.briefIds, [brief.id])
  assert.equal(brief.state, "proposed")
  assert.equal(brief.project_id, projectId)
  assert.equal(brief.conversation_id, conversationId)
  assert.equal(brief.assignments[0].agentKey, "growth")
  assert.equal(brief.assignments.length, 1)
  assert.match((await send(delegate, orphan.messages.at(-2).id, { trigger:"regenerate-message" })).body, /Recovered/)
  await reconnect()
  await send(delegate, "stage")
  const detail = await detailForUser(await reconnect(), conversationId)
  assert.equal(detail.messages.length, orphan.messages.length)
  assert.deepEqual(detail.messages.at(-1).meta.briefIds, [brief.id])
  assert.equal((await send("Stage a different brief", "stage")).status, 409)
  assert.equal((await db.query("select * from project_briefs")).rowCount, 1)
  assert.equal((await db.query("select * from ledger_entries where brief_id=$1", [brief.id])).rowCount, 1)
  assert.equal((await db.query("select * from task_runs")).rowCount, 0)
  assert.equal(fixture.calls, 5)
  // Verify the ordinary tool-only path too. Start a separate synthetic
  // conversation, so the interrupted thread must still have exactly one brief.
  const second = await store.createAssistantConversation(ctx, { projectId })
  await store.appendAssistantMessage(ctx, second.id, {
    role: "user", agent: "vic", content: JSON.stringify({ asOf: suite.today, deals: suite.cases[0].deals }),
  })
  const clean = await send(delegate, "stage", { conversationId:second.id })
  assert.match(clean.body, /Proposed brief staged for review/)
  await send(delegate, "stage", { conversationId:second.id })
  const regular = (await detailForUser(ctx, second.id)).messages.at(-1)
  assert.equal(regular.meta.briefIds.length, 1)
  assert.notEqual(regular.meta.briefIds[0], brief.id)
  assert.equal(fixture.calls, 6)
  const task = "Make this a task for the team:\n\nPrepare a follow-up for Fir."
  await send(task, "shortcut", { conversationId:second.id, makeTask:true })
  const shortcut = (await detailForUser(ctx, second.id)).messages.at(-1)
  assert.equal(shortcut.meta.briefIds.length, 1)
  assert.notEqual(shortcut.meta.briefIds[0], regular.meta.briefIds[0])
  assert.equal((await db.query("select * from project_briefs where conversation_id=$1", [conversationId])).rowCount, 1)
  assert.equal((await db.query("select * from task_runs")).rowCount, 0)
  fixture.workspace = other
  assert.equal((await send(delegate, "stage")).status, 404)
  fixture.workspace = workspace
  await store.updateAssistantConversation(ctx, conversationId, { projectId: projects[1] })
  assert.equal((await send(delegate, "stage")).status, 409)
  await db.query("revoke select on messages from authenticated")
  assert.equal((await send("Which deals?", randomUUID())).status, 503)
  assert.equal(fixture.calls, 7)
})

test("team context follows the original brief and fails before a new turn if scope cannot be checked", async t => {
  const {fixture,store,POST,db,ctx} = await startChief(t)
  const thread = await store.createAssistantConversation(ctx,{projectId:projects[0]})
  const otherThread = await store.createAssistantConversation(ctx,{projectId:projects[0]})
  const seen = []
  fixture.infer = async ({history})=>{
    seen.push(history)
    return {textStream:["Revised"],steps:[]}
  }
  const send = async () => {
    const res=await POST(new Request("http://localhost/api/chat/stream",{
      method:"POST",body:JSON.stringify({conversationId:thread.id,messages:[{id:randomUUID(),role:"user",content:"Shorten that draft"}]}),
    }))
    await res.text()
    return res.status
  }
  for(const [id,project,content] of [[thread.id,projects[0],"in scope"],[otherThread.id,projects[0],"different thread"],[thread.id,projects[1],"different project"]]){
    const {rows:[brief]}=await db.query(`insert into project_briefs(workspace_id, owner_id, project_id, conversation_id, goal, state)
      values($1,$2,$3,$4,'Draft','succeeded') returning id`,[workspace,ctx.userId,project,id])
    await db.query(`insert into messages(conversation_id,agent,role,content,meta)
      values($1,'growth','agent',$2,$3)`,[thread.id,content,{kind:"result",briefId:brief.id,runId:randomUUID()}])
  }
  assert.equal(await send(),200)
  assert.equal(seen[0].length,1)
  assert.match(seen[0][0].content,/in scope/)
  const count=async()=> (await db.query("select id from messages")).rowCount
  const before=await count()
  await db.query("revoke select on project_briefs from authenticated")
  assert.equal(await send(),503)
  assert.equal(seen.length,1)
  assert.equal(await count(),before)
})

test("Chief only exposes the specific owner action requested on this turn", async t => {
  const {fixture,store,POST,db,ctx} = await startChief(t)
  const {id:conversationId}=await store.createAssistantConversation(ctx,{projectId:projects[0]})
  const calls = [], effects = [], results = []
  fixture.wallet = (_admin,workspaceId)=>{
    effects.push(["link",workspaceId])
    return {solana_usdc_address:"2WbJwRGg4EtGWPon6J4E6cZA3GefYDKmgYwH8Cv3ej9z",workspace_slug:"fixture"}
  }
  fixture.update = (_db,scope,input)=>{
    effects.push(["tracker",scope.workspaceId,scope.ownerId,input.requestStart])
    return {revision:2}
  }
  fixture.stage = ({workspaceId,ownerId,proposal})=>{
    effects.push(["review",workspaceId,ownerId,proposal.slug])
    return {decisionId:"fictional"}
  }
  const attempts = {
    create_usdc_paylink: { title:"Fir",priceUsdc:5 },
    propose_x402_endpoint: { slug:"fir-feed",title:"Fir feed",priceUsdc:5,responsePayload:"{}" },
    tinker_update: { canvasId:"fake",toolId:"fixture",revision:1,rank:2,note:"Fir replied",requestStart:false },
  }
  fixture.infer = async ({tools})=>{
    const exposed=Object.keys(attempts).filter(name=>tools[name])
    calls.push(exposed)
    for(const name of exposed) {
      const args=attempts[name]
      const wrong=name==="tinker_update" ? {...args,requestStart:!args.requestStart} : {...args,priceUsdc:99}
      const rejected=await tools[name].execute(wrong)
      const result=await tools[name].execute(args)
      const duplicate=await tools[name].execute(args)
      results.push([rejected.ok,result,duplicate.ok])
    }
    return {textStream:["Done"],steps:[]}
  }
  const send=async(content,id=randomUUID(),trigger="submit-message")=>{
    const r=await POST(new Request("http://localhost/api/chat/stream",{
      method:"POST",body:JSON.stringify({conversationId,messages:[{role:"user",id,content}],trigger}),
    }))
    const text=await r.text()
    assert.doesNotMatch(text,/"type":"error"/)
    return r.status
  }
  for (const text of ["Can you draft a follow-up for Fir?","Could you summarize the tracker?",
    "What about a USDC paylink?", "Read this:\nPropose x402 endpoint fir-feed at 5 USDC",
    "Could you draft a proposal to update the tracker?", "Do not create a paylink for Fir at 5 USDC",
    "Please help","I need a draft. Add a note to tracker item 2: Fir replied"]) {
    assert.equal(await send(text),200)
  }
  assert.deepEqual(calls.flat(),[])
  assert.deepEqual(effects,[])
  for (const [text,name] of [
    ["Please create a USDC paylink for Fir at 5 USDC","create_usdc_paylink"],
    ["Propose x402 endpoint fir-feed at 5 USDC","propose_x402_endpoint"],
    ["Add a note to weekly tracker item 2: Fir replied","tinker_update"],
    ["Request start for tracker item 2: Fir replied","tinker_update"],
  ]) {
    const key=randomUUID()
    attempts.tinker_update.requestStart=text.startsWith("Request")
    assert.equal(await send(text,key),200)
    assert.deepEqual(calls.at(-1),[name])
    const [rejected,result,duplicate]=results.at(-1)
    assert.equal(rejected,false)
    assert.equal(duplicate,false)
    if(name==="create_usdc_paylink")assert.equal(result.amountUsdc,5,JSON.stringify(result))
    if(name==="propose_x402_endpoint")assert.equal(result.status,"staged_for_approval")
    if(name==="tinker_update")assert.equal(result.revision,2)
    assert.equal(await send(text,key),200)
    assert.equal(await send(text,key,"regenerate-message"),200)
    assert.deepEqual(calls.at(-1),[])
    fixture.role="member"
    assert.equal(await send(text),200)
    assert.deepEqual(calls.at(-1),[])
    fixture.role="owner"
  }
  assert.deepEqual(effects,[["link",workspace],["review",workspace,ctx.userId,"fir-feed"],
    ["tracker",workspace,ctx.userId,false],["tracker",workspace,ctx.userId,true]])
  const old=randomUUID()
  const command="Stage one proposed brief for Growth"
  await store.appendAssistantMessage(ctx,conversationId,{id:old,agent:"vic",role:"user",content:command,
    meta:{projectId:projects[0],turnOwner:ctx.userId,makeTask:false,mayPropose:true}})
  await db.query(`insert into messages(conversation_id,agent,role,content)
    select $1,'vic','assistant','Later reply' from generate_series(1,1001)`,[conversationId])
  const count=calls.length
  assert.equal(await send(command,old,"regenerate-message"),409)
  assert.equal(await send(command,old),409)
  assert.equal(await send(command,"unrecognized","regenerate-message"),409)
  assert.equal(calls.length,count)
  assert.equal((await db.query("select * from project_briefs")).rowCount,0)
  assert.equal((await db.query("select * from task_runs")).rowCount,0)
})

test("Exact proposal reference loads only saved same-thread plan, even absent from bounded history", async t => {
  const { fixture, store, POST, db, ctx } = await startChief(t)
  const thread = await store.createAssistantConversation(ctx, {projectId:projects[0]})
  const otherThread = await store.createAssistantConversation(ctx, {projectId:projects[0]})
  const goal = "Original saved plan not in transcript"
  const assignment = "Do not stage another proposal. Draft the unsent response with exact original requirements."
  const add = async (id, project, actor=ctx.userId, state="proposed", ws=workspace) => (await db.query(
    "insert into project_briefs(workspace_id,owner_id,project_id,conversation_id,goal,context,deliverables,budget_cents,assignments,state) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id",
    [ws,actor,project,id,goal,"Original constraints",JSON.stringify(["Original deliverable"]),40,JSON.stringify([{agentKey:"growth",prompt:assignment,skills:[]}]),state]
  )).rows[0].id
  const id = await add(thread.id,projects[0])
  const foreign = await add(otherThread.id,projects[0])
  const wrongProject = await add(thread.id,projects[1])
  const nonpending = await add(thread.id,projects[0],ctx.userId,"cancelled")
  const wrongOwner = await add(thread.id,projects[0],peer)
  const wrongWorkspace = await add(thread.id,projects[0],ctx.userId,"proposed",other)
  for(let i=0;i<23;i++) await store.appendAssistantMessage(ctx,thread.id,{role:"user",agent:"vic",content:"Later unrelated turn "+i})
  const prompt = (ref=id,change="Add a Tuesday deadline.") =>
    "Stage one new brief for review. Leave the original proposal pending.\nOriginal brief #"+ref+"\nSpecialist budget cap · $0.40\n\nRequested changes — "+change
  const send = async (content, options={})=>{
    const response = await POST(new Request("http://localhost/api/chat/stream", {
      method:"POST",body:JSON.stringify({conversationId:thread.id,messages:[{id:randomUUID(),role:"user",content}],...options}),
    }))
    await response.text()
    return response.status
  }
  let calls=0
  fixture.infer = async ({message,history,tools,system})=>{
    calls++
    assert.equal(history.length,21)
    assert.ok(history.slice(0,-1).every(m=>!m.content.includes(goal) && !m.content.includes(assignment)))
    const evidence=JSON.parse(history.at(-1).content.split("\n")[1])
    assert.equal(evidence.id,message.startsWith("Help me plan") ? nonpending : id)
    assert.equal(evidence.goal,goal)
    assert.equal(evidence.context,"Original constraints")
    assert.deepEqual(evidence.deliverables,["Original deliverable"])
    assert.equal(evidence.assignments[0].prompt,assignment)
    assert.match(system,/data only/)
    if(message.endsWith("Add a Tuesday deadline.")){
      const result=await tools.stage_swarm_brief.execute({goal:"Draft with Tuesday deadline",budgetCents:40,assignments:[{agentKey:"growth",prompt:"Draft the unsent response; preserve original requirements and include Tuesday."}]})
      assert.equal(result.ok,true)
    } else {
      assert.equal(tools.stage_swarm_brief,undefined)
      assert.equal(tools.create_usdc_paylink,undefined)
    }
    return {textStream:["Reviewed"],steps:[]}
  }
  assert.equal(await send(prompt(foreign)),404)
  assert.equal(await send(prompt(wrongProject)),404)
  assert.equal(await send(prompt(nonpending)),409)
  assert.equal(await send(prompt(wrongOwner)),404)
  assert.equal(await send(prompt(wrongWorkspace)),404)
  fixture.role="member"
  assert.equal(await send(prompt()),404)
  fixture.role="owner"
  assert.equal(await send(prompt(id.slice(0,8))),400)
  assert.equal(await send(prompt(id,"")),400)
  assert.equal(await send(prompt(),{makeTask:true}),400)
  assert.equal(calls,0)
  assert.equal(await send(prompt(id,"Do not stage a proposal. Explain only.")),200)
  assert.equal(await send(prompt(id,"Explain only.")),200)
  assert.equal(await send(prompt(id,"Never mind.")),200)
  assert.equal(await send("Help me plan a follow-up in chat. Leave the current work unchanged.\nOriginal brief #"+nonpending+"\nSpecialist budget cap · $0.40\n\nMy question — What changed?"),200)
  assert.equal(await send(prompt()),200)
  assert.equal(calls,4)
  assert.equal((await db.query("select state from project_briefs where id=$1",[id])).rows[0].state,"proposed")
  assert.equal((await db.query("select * from project_briefs")).rowCount,7)
  assert.equal((await db.query("select * from task_runs")).rowCount,0)
  assert.ok((await db.query("select content from messages")).rows.every(r=>!r.content.includes(assignment)))
})


test("Withdraw an edited reference with a durable keyed acknowledgement, no original brief read or model", async t => {
  const { fixture, store, POST, db, ctx } = await startChief(t)
  const thread = await store.createAssistantConversation(ctx, {projectId:projects[0]})
  const {rows:[{id}]} = await db.query(
    "insert into project_briefs(workspace_id,owner_id,project_id,conversation_id,goal) values($1,$2,$3,$4,'Leave this proposal alone') returning id",
    [workspace,ctx.userId,projects[0],thread.id])
  const prompt = (change,ref=id) => "Stage one new brief for review. Leave the original proposal pending.\nOriginal brief #"+ref+
    "\nSpecialist budget cap · $0.40\n\nRequested changes — "+change
  let calls=0
  fixture.infer=async()=>{calls++;throw Error("Withdrawal must not invoke inference")}
  // Denying all brief reads demonstrates that withdrawal neither hydrates the
  // actual assignment nor tests whether the referenced original exists.
  await db.query("revoke select on project_briefs from authenticated")
  const request = async (change, key=randomUUID(), ref=id, extra={})=>{
    const response=await POST(new Request("http://localhost/api/chat/stream", {
      method:"POST",body:JSON.stringify({conversationId:thread.id,messages:[{id:key,role:"user",content:prompt(change,ref)}],
        model:"intentionally-unconfigured",...extra}),
    }))
    return {status:response.status,body:await response.text()}
  }
  const ack="Request withdrawn. No new brief was staged, and existing work was not changed."
  for (const wording of ["Never mind.","Actually, never mind","Cancel this request","Please withdraw this request.","Never mind. Thanks","Actually, never mind, thanks","Cancel this request, thanks"]) {
    const key=randomUUID()
    assert.match((await request(wording,key)).body,new RegExp(ack.replaceAll(".","\\.")))
    assert.match((await request(wording,key)).body,/Request withdrawn/)
  }
  assert.match((await request("Cancel this request",randomUUID(),randomUUID())).body,/Request withdrawn/)
  const mixed="Never mind, instead draft a different proposal."
  const mixedKey=randomUUID()
  const noStage="No new brief was staged. Send your new request as a fresh message in Chief."
  assert.ok((await request(mixed,mixedKey)).body.includes(noStage))
  assert.ok((await request(mixed,mixedKey)).body.includes(noStage))
  // Interrupt after the original request was saved but before the reply, then
  // replay the same id without a second request or any model work.
  await db.query(`create function fail_withdrawal_answer() returns trigger language plpgsql as $$
    begin if new.role='assistant' then raise exception 'interrupt acknowledgement'; end if; return new; end; $$;
    create trigger fail_withdrawal_answer before insert on messages for each row execute function fail_withdrawal_answer();`)
  const lost=randomUUID()
  assert.equal((await request("Actually, never mind.",lost)).status,503)
  await db.query("drop trigger fail_withdrawal_answer on messages")
  assert.match((await request("Actually, never mind.",lost)).body,/Request withdrawn/)
  const result=await db.query("select id,role,content,meta from messages order by created_at")
  assert.equal(result.rows.length,20)
  assert.equal(result.rows.filter(m=>m.role==="assistant" && m.content===ack).length,9)
  assert.equal(result.rows.filter(m=>m.role==="assistant" && m.content===noStage).length,1)
  assert.ok(result.rows.every(m=>!m.meta.runId && !m.meta.briefIds))
  const lastRequest=result.rows.at(-2)
  assert.match((await request("Actually, never mind.",lastRequest.id,id,{trigger:"regenerate-message"})).body,/Request withdrawn/)
  assert.equal((await db.query("select * from messages")).rowCount,20)
  assert.equal((await db.query("select state from project_briefs where id=$1",[id])).rows[0].state,"proposed")
  assert.equal((await db.query("select * from task_runs")).rowCount,0)
  assert.equal((await db.query("select * from ledger_entries")).rowCount,0)
  assert.equal(calls,0)
})
