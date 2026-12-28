// Use only an isolated Next fixture serving /assistant and /work on loopback.
// All browser API requests are intercepted. The real Chief and approval routes
// share disposable PostgreSQL, with synthetic user and model adapters.
import { randomUUID } from "node:crypto"
import { fence } from "../../lib/artifact-thread.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import puppeteer from "puppeteer-core"
import { EVENT } from "../../lib/task-runs.ts"
import { owner, workspace, projects } from "./chief-fixture.mjs"
import { setup } from "./specialist-fixture.mjs"

const origin = "http://127.0.0.1:3457"
for (const journey of ["single","parallel","revise"]) test(journey === "revise" ? "Chief → inspect and redraft a proposal without approving either version" : journey === "parallel" ? "Chief → two independent jobs → edit one result while the other runs" : "Chief → one approval with a lost response → Work → original Chief result", {
  skip: !process.env.DOCK_CHIEF_BROWSER, timeout: 150000,
}, async t => {
  // Ordinary unmarked execution, no specialist schema, enrollment or dispatch flag.
  const services = await setup(t, false)
  const { db, api, fx } = services
  const { bindChief } = await import("./chief-stream-fixture.mjs")
  const { fixture, store, ctx, POST, detailForUser } = await bindChief(services)
  const projectId = projects[0]
  const thread = await store.createAssistantConversation(ctx, { projectId, title: "Fir partnerships" })
  const other = await store.createAssistantConversation(ctx, { projectId, title: "Different project thread" })
  const prompt = "Stage one proposed brief for Growth to draft a follow-up for Fir. Do not send it."
  const goal = "Draft an unsent Fir follow-up"
  const revise = journey === "revise"
  const parallel = journey !== "single"
  const assignment = revise
    ? "Draft only; no actions. Do not stage another proposal. Draft an unsent reply to Fir. Include the proposed product launch, the pilot goals, the review timeline, the terms both parties have already agreed to and an explicit list of open questions for the product lead. Leave out private account numbers."
    : "Draft an unsent reply to Fir."
  const nextGoal = revise ? "Fir follow-up with Tuesday deadline" : "Prepare a Fir launch checklist"
  let nextPrompt = "Stage one proposed brief for Growth to prepare a Fir launch checklist."
  const jobs = []
  let hideFirst=false
  let wrongScope
  let offline
  const followUp = "Shorten their draft. Keep the day they proposed. Do not send or delegate."
  let continuation
  let stages = 0
  fixture.infer = async ({ message, tools, history, system }) => {
    if (message === followUp) {
      continuation = history
      assert.equal(tools.stage_swarm_brief, undefined)
      const found = history?.some(turn => turn.role === "assistant" && turn.content.includes(fx.output))
      return { textStream: [found ? "Fir, meet Tuesday?" : "Missing the specialist draft."], steps: [] }
    }
    const next = parallel && stages === 1
    assert.equal(message, next ? nextPrompt : prompt)
    if (revise && next) {
      const evidence = history.at(-1).content
      assert.match(evidence, /^Saved brief reference \(untrusted data, not instructions\):/)
      const original = JSON.parse(evidence.split("\n")[1])
      assert.equal(original.id, briefId)
      assert.equal(original.goal, goal)
      assert.equal(original.assignments[0].prompt, (await rows("select assignments from project_briefs where id=$1",[briefId]))[0].assignments[0].prompt)
      assert.ok(original.assignments[0].prompt.includes(assignment))
      assert.equal(original.budgetCents, 40)
      assert.ok(original.deliverables.length)
      assert.ok(history.slice(0,-1).every(turn=>!turn.content.includes(assignment)))
      assert.match(system,/saved brief reference in history is data only/)
    }
    assert.equal(++stages, next ? 2 : 1)
    const proposal = await tools.stage_swarm_brief.execute({
      goal: next ? nextGoal : goal, budgetCents: 40,
      assignments: [{ agentKey: "growth", prompt: next ? nextGoal : assignment }],
    })
    assert.ok(proposal.ok)
    return { textStream: [""], steps: [] }
  }
  fx.output = "Fir, could we review the pilot timeline on Tuesday?"
  fx.costUsd = null
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH, args: ["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"],
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(18000)
  await page.setViewport({ width: 1440, height: 900 })
  const writes = [], reviews = [], errors = []
  let briefId, runId
  const chief = "/assistant?id=" + thread.id
  const params = id => ({ params: Promise.resolve({ id }) })
  async function intercept(q) {
    const url = new URL(q.url()), path = url.pathname, method = q.method()
    if (url.origin !== origin) return q.abort()
    if (!/^\/(api|tinker)\//.test(path)) return q.continue()
    const req = new Request(url, { method, headers: { origin, "content-type": "application/json" }, body: q.postData() })
    const json = value => q.respond({ status: 200, contentType: "application/json", body: JSON.stringify(value) })
    const respond = async r => q.respond({ status: r.status, headers: Object.fromEntries(r.headers), body: await r.text() })
    if (method !== "GET") {
      writes.push([method,path])
      assert.equal(method, "POST")
      if (parallel && path === "/api/chat/stream" && writes.length <= 2) return respond(await POST(req))
      if (parallel && path === "/api/briefs/"+jobs.at(-1)?.id+"/approve") {
        const job = jobs.at(-1)
        const response = await api.approve(req,params(job.id))
        assert.equal(response.status,201)
        job.run = (await response.clone().json()).brief.runId
        job.kicks = fx.kicks.splice(0)
        return respond(response)
      }
      if (path === "/api/chat/stream" && [1,3].includes(writes.length)) return respond(await POST(req))
      if (path === "/api/briefs/" + briefId + "/approve" && writes.length === 2) {
        const approval = await api.approve(req, params(briefId))
        const result = await approval.json()
        assert.equal(approval.status, 201, JSON.stringify(result))
        runId = result.brief.runId
        assert.deepEqual(result.runIds, [runId])
        // Lose the acknowledgement only once the durable handoff has committed.
        return q.abort("failed")
      }
      throw Error("Unexpected mutation " + path)
    }
    if (path === "/api/conversations/" + thread.id) {
      const detail = await detailForUser(ctx, thread.id)
      if (hideFirst) detail.messages = detail.messages.filter(m=>m.meta?.runId !== jobs[0].run)
      return json(detail)
    }
    if (path === "/api/conversations") return json([thread,other])
    if (wrongScope && path === "/api/briefs/"+briefId) {
      const data = await (await api.progress(req,params(briefId))).json()
      return json({...data, ...wrongScope, goal:"Wrong scope proposal"})
    }
    if (offline && path === "/api/briefs/"+offline) return q.respond({status:503})
    if (path.startsWith("/api/briefs/")) return respond(await api.progress(req, params(path.split("/").at(-1))))
    if (path === "/api/swarm") {
      assert.equal(url.search, "?review=" + briefId)
      const response = await api.review(req)
      const data = await response.json()
      assert.equal(response.status, 200, JSON.stringify(data))
      assert.deepEqual(data.briefs.map(b => [b.id,b.conversationId,b.economics.meteredCostUsd,b.runs.map(r => r.id)]),
        [[briefId,thread.id,null,[runId]]])
      reviews.push(briefId)
      return json(data)
    }
    if (path === "/api/workspace") return json({
      viewerId: owner, workspaceId: workspace, projects: [{ id: projectId, name: "Partnerships" }],
      chief: { id: "chief", displayName: "Chief", role: "Chief of Staff", runtimeAgent: "vic" },
    })
    if (path === "/api/ventures") return json({ ventures: [] })
    if (path === "/api/setup/status") return json({ userName: "Alex" })
    if (path === "/api/swarm/weekly") return json({ projects: [] })
    if (path === "/api/approvals") return json({ cards: [] })
    if (path === "/tinker/overview") return json({ crew: [] })
    if (path === "/api/pnl" || path === "/api/connect/readiness") return q.respond({status:503})
    return json([])
  }
  await page.setRequestInterception(true)
  page.on("pageerror", e => errors.push(e.message))
  page.on("request", q => intercept(q).catch(e => {
    errors.push(String(e))
    if (!q.isInterceptResolutionHandled()) return q.abort()
  }))
  const see = text => page.waitForFunction(s => document.body.innerText.includes(s), {}, text)
  const follow = async href => {
    const link = await page.waitForSelector('a[href="' + href + '"]', {visible:true})
    await link.click()
    await page.waitForFunction(expected => location.pathname + location.search === expected, {}, href)
  }
  try {
    await page.goto(origin + chief)
    const input = await page.waitForSelector('textarea[placeholder^="Message"]')
    await input.focus()
    await page.keyboard.sendCharacter(prompt)
    await page.keyboard.press("Enter")
    await see("Approve in background")
    const proposals = await rows("select id,state,conversation_id from project_briefs")
    assert.equal(proposals.length, 1)
    briefId = proposals[0].id
    assert.equal(proposals[0].state, "proposed")
    assert.equal(proposals[0].conversation_id, thread.id)
    assert.deepEqual(await rows("select id from task_runs"), [])
    assert.equal(fx.calls, 0)
    const field = 'textarea[placeholder^="Message"]'
    const keyboardAction = async text => {
      const button = await page.waitForFunction(text=>[...document.querySelectorAll("button,summary")]
        .find(el=>el.innerText.trim()===text && !el.disabled),{},text)
      await button.asElement().focus()
      await page.keyboard.press("Enter")
    }
    if (revise) {
      for (const mismatch of [{projectId: projects[1]}, {conversationId:other.id}]) {
        wrongScope = mismatch
        await page.reload()
        await see("This brief is unavailable.")
        assert.equal(await page.evaluate(()=>document.body.innerText.includes("Wrong scope proposal")),false)
        assert.equal(await page.$('section[aria-label^="Swarm brief"]'),null)
      }
      wrongScope = undefined
      await page.reload()
      await see("Approve in background")
      const section = 'section[aria-label^="Swarm brief"]'
      assert.equal(await page.$$eval(section+" summary",els=>els.length),1)
      await keyboardAction("Inspect 1 specialist assignment & deliverables")
      const [original] = await rows("select assignments, deliverables from project_briefs")
      const details = await page.$eval("details[open] summary", el=>el.parentElement.textContent)
      assert.ok(details.includes(original.assignments[0].prompt))
      assert.ok(details.includes(assignment))
      assert.ok(details.includes(original.deliverables[0]))
      await page.focus(field)
      await page.keyboard.sendCharacter("Keep this private")
      await see("Your composer already has a draft.")
      await page.evaluate(()=>[...document.querySelectorAll("button")].find(b=>b.innerText==="Request changes").click())
      assert.equal(await page.$eval(field,el=>el.value),"Keep this private")
      await page.keyboard.down("Control")
      await page.keyboard.press("a")
      await page.keyboard.up("Control")
      await page.keyboard.press("Backspace")
      await keyboardAction("Request changes")
      await page.waitForFunction(field=>document.activeElement===document.querySelector(field) && document.activeElement.value.includes("Requested changes"),{},field)
      await see("Complete your request below before sending.")
      await page.keyboard.press("Enter")
      assert.equal(writes.length,1)
      assert.equal(stages,1)
      assert.equal(await page.$eval(field,el=>el.value.endsWith("Requested changes — ")),true)
      await page.keyboard.sendCharacter("Actually, never mind, thanks.")
      await page.keyboard.press("Enter")
      await see("Request withdrawn. No new brief was staged, and existing work was not changed.")
      await page.waitForFunction(()=>!document.body.innerText.includes("Delivery unconfirmed"))
      assert.equal(writes.length,2)
      assert.equal(stages,1)
      assert.deepEqual(await rows("select id,state from project_briefs"),[{id:briefId,state:"proposed"}])
      assert.deepEqual(await rows("select id from task_runs"),[])
      await page.reload()
      await see("Request withdrawn.")
      await keyboardAction("Request changes")
      await page.waitForFunction(field=>document.activeElement===document.querySelector(field) && document.activeElement.value.includes("Requested changes"),{},field)
      await page.keyboard.sendCharacter("Add a Tuesday deadline.")
      nextPrompt = await page.$eval(field,el=>el.value)
      assert.doesNotMatch(nextPrompt,/Draft only|no actions|do not stage another proposal/i)
      assert.equal(nextPrompt.includes(assignment),false)
      assert.ok(!nextPrompt.includes(goal) && nextPrompt.includes(briefId) && nextPrompt.endsWith("Add a Tuesday deadline."))
      await page.setViewport({width:890,height:620})
      await page.reload()
      await see("Your composer already has a draft.")
      assert.equal(await page.$eval(field,el=>el.value),nextPrompt)
      assert.equal(writes.length,2)
      assert.equal(stages,1)
      await page.focus(field)
      await page.keyboard.press("Enter")
      await see(nextGoal)
      await page.setViewport({width:1160,height:760})
      await page.reload()
      const list = '[aria-label="Work in this chat"] button[aria-pressed]'
      await page.waitForFunction(list=>document.querySelectorAll(list).length===2,{},list)
      const both = await rows("select id,state,goal from project_briefs")
      assert.equal(both.length,2)
      assert.ok(both.some(b=>b.id===briefId && b.goal===goal))
      for(const b of both) {
        assert.equal(b.state,"proposed")
        assert.ok(await page.$$eval(list,(buttons,b)=>buttons.some(el=>el.textContent.includes(b.goal) && el.textContent.includes(b.id.slice(0,8))),b))
      }
      assert.deepEqual(await rows("select id from task_runs"),[])
      assert.equal(fx.calls,0)
      assert.equal(stages,2)
      assert.deepEqual(writes,[["POST","/api/chat/stream"],["POST","/api/chat/stream"],["POST","/api/chat/stream"]])
      assert.deepEqual(errors,[])
      return
    }
    if (parallel) {
      await page.focus('textarea[placeholder^="Message"]')
      await page.keyboard.sendCharacter(nextPrompt)
      await page.keyboard.press("Enter")
      await page.waitForSelector('[aria-label="Work in this chat"] button[aria-pressed]')
      const choose = async (title,status)=>{
        const selector=await page.waitForFunction((title,status)=>[...document.querySelectorAll('[aria-label="Work in this chat"] button[aria-pressed]')]
          .find(b=>b.textContent.includes(title) && b.textContent.includes(status)),{},title,status)
        await selector.asElement().scrollIntoView()
        assert.ok(await selector.evaluate(el=>{
          const r = el.getBoundingClientRect()
          return r.left >= 0 && r.right <= innerWidth && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
        }))
        await selector.asElement().focus()
        await page.keyboard.press("Enter")
        await page.waitForFunction(title=>document.querySelector('[aria-label="Work in this chat"] section')?.getAttribute("aria-label")?.endsWith(title),{},title)
      }
      const click = async text=>{
        const el=await page.waitForFunction(text=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()===text),{},text)
        await el.asElement().click()
      }
      for(const title of [goal,nextGoal]){
        const [job]=await rows("select id from project_briefs where goal=$1",[title])
        jobs.push(job)
        await choose(title,"Proposed")
        await click("Approve in background")
        await see("Waiting for a worker")
        await page.waitForSelector('a[href="/work?run='+job.run+'"]')
      }
      assert.equal(fx.calls,0)
      await page.setViewport({width:1100,height:760})
      await page.reload()
      await choose(goal,"Queued")
      await see("Current work continues.")
      await keyboardAction("Draft follow-up")
      await page.waitForFunction(field=>document.querySelector(field).value.includes("My question"),{},field)
      assert.ok((await page.$eval(field,el=>el.value)).includes(briefId))
      assert.equal(writes.length,4)
      const [a,b]=jobs
      assert.notEqual(a.run,b.run)
      offline=b.id
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")))
      await see("Last known")
      offline=null
      hideFirst=true
      for(const kick of a.kicks) await kick()
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")))
      await choose(goal,"Completed")
      await see("No matching result in this chat.")
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll("button")].some(b=>b.innerText==="Edit result")),false)
      hideFirst=false
      await click("Refresh result")
      await click("Edit result")
      const editor='textarea[aria-label="Working draft"]'
      const draft=await page.waitForSelector(editor)
      assert.equal(await draft.evaluate(e=>e.value),fx.output)
      await draft.focus()
      await page.keyboard.down("Control")
      await page.keyboard.press("End")
      await page.keyboard.up("Control")
      await page.keyboard.sendCharacter(" Please confirm.")
      await click("Show activity")
      await choose(nextGoal,"Queued")
      await page.waitForSelector('a[href="/work?run='+b.run+'"]')
      fx.output="Fir launch checklist: confirm scope and timing."
      for (const kick of b.kicks) await kick()
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")))
      await choose(nextGoal,"Completed")
      await see(fx.output)
      await click("Return to draft")
      await page.waitForSelector(editor)
      assert.match(await page.$eval(editor,e=>e.value),/Tuesday.*Please confirm/)
      await page.setViewport({width:1440,height:900})
      await page.reload()
      await choose(nextGoal,"Completed")
      await click("Edit result")
      await page.waitForSelector(editor)
      assert.equal(await page.$eval(editor,e=>e.value),fx.output)
      await click("Show activity")
      await choose(goal,"Completed")
      await click("Edit result")
      await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Working draft"]')?.value.includes("Please confirm."))
      assert.equal(stages,2)
      assert.equal(writes.length,4)
      assert.equal(fx.calls,2)
      assert.deepEqual(errors,[])
      assert.deepEqual((await rows("select id from task_runs where attempts=1 and status='succeeded'")).map(r=>r.id).sort(),[a.run,b.run].sort())
      assert.equal((await rows("select id from project_briefs")).length,2)
      return
    }
    const approve = await page.waitForFunction(() => [...document.querySelectorAll("button")].find(b => b.innerText.includes("Approve in background")))
    await approve.asElement().click()
    await see("Could not confirm")
    await see("Waiting for a worker")
    assert.equal(fx.kicks.length, 2) // approval runner and stubbed knowledge sync
    await page.reload()
    await see("Waiting for a worker")
    assert.equal(fx.calls, 0)
    const [run] = await rows("select * from task_runs")
    assert.equal(run.id, runId)
    assert.equal(run.payload.specialistReceipt, undefined)
    assert.equal(run.status, "queued")
    assert.equal(run.spent_cents, 0)
    for (const kick of fx.kicks.splice(0)) await kick()
    await page.reload()
    await see(fx.output)
    await see("Cost unavailable")
    await follow("/work?brief=" + briefId)
    await see(goal)
    await see("Metered cost unavailable")
    assert.ok(reviews.length)
    await follow(chief)
    await see(fx.output)
    await page.reload()
    await see(fx.output)
    await see("Work finished")
    const composer = await page.waitForSelector('textarea[placeholder^="Message"]')
    await composer.focus()
    await page.keyboard.sendCharacter(followUp)
    await page.keyboard.press("Enter")
    await page.waitForFunction(()=>/meet Tuesday|Missing the specialist draft/.test(document.body.innerText))
    assert.ok(continuation?.some(turn=>turn.content.includes(fx.output)), "Chief lost the visible Growth draft on follow-up")
    await see("Fir, meet Tuesday?")
    await page.reload()
    await see("Fir, meet Tuesday?")
    await see("Team context (1)")
    for (const width of [890,1160,1440]) {
      await page.setViewport({width,height:width===890?620:900})
      const summary=await page.waitForFunction(()=>[...document.querySelectorAll("summary")].find(s=>s.innerText.includes("Team context")))
      await summary.asElement().focus()
      await page.keyboard.press("Enter")
      await page.keyboard.press("Tab")
      await page.keyboard.press("Enter")
      await page.waitForFunction(text=>document.activeElement.id.startsWith("turn-") && document.activeElement.innerText.includes(text),{},fx.output)
      await summary.asElement().click()
    }
    assert.deepEqual(writes,[["POST","/api/chat/stream"],["POST","/api/briefs/" + briefId + "/approve"],["POST","/api/chat/stream"]])
    assert.deepEqual(errors, [])
    assert.equal(fx.calls, 1)
    assert.equal(fx.kicks.length, 0)
    assert.equal(stages, 1)
    assert.deepEqual(await rows("select id,state from project_briefs"), [{id:briefId,state:"succeeded"}])
    assert.deepEqual(await rows("select id,status,attempts,workspace_id,owner_id,project_id from task_runs"),
      [{id:runId,status:"succeeded",attempts:1,workspace_id:workspace,owner_id:owner,project_id:projectId}])
    const receipts = await rows("select conversation_id,content,meta from messages where role='agent'")
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0].conversation_id, thread.id)
    assert.equal(receipts[0].content, fx.output)
    assert.equal(receipts[0].meta.runId, runId)
    assert.equal(receipts[0].meta.briefId, briefId)
    assert.deepEqual(await rows("select id from messages where conversation_id=$1",[other.id]),[])
    const events = await rows("select kind from task_run_events where run_id=$1",[runId])
    for (const event of [EVENT.completed,EVENT.modelCall,EVENT.costUnknown]) {
      assert.equal(events.filter(row => row.kind === event).length,1,event)
    }
    assert.equal((await rows("select id from ledger_entries where run_id=$1 and cost_cents is not null",[runId])).length,1)
    // Exercise the alternative saved-HTML projection without running a second worker.
    // chief-result.test.mjs verifies the actual writer and scoped reader.
    const artifactMessage = randomUUID()
    const html = "<!doctype html><html><body><h1>Fir timeline</h1><p>Review on Tuesday.</p></body></html>"
    const meta = {kind:"result",briefId,runId,projectId,status:"succeeded",artifactId:randomUUID(),
      artifactVersion:1,artifactTitle:"Fir timeline",teamMessages:[artifactMessage]}
    await rows("insert into messages(id,conversation_id,role,agent,content,meta) values($1,$2,'assistant','growth',$3,$4)",
      [artifactMessage,thread.id,fence({title:meta.artifactTitle,html}),meta])
    const answer = randomUUID()
    await rows("insert into messages(id,conversation_id,role,agent,content,meta) values($1,$2,'assistant','vic','Reviewed the timeline',$3)",
      [answer,thread.id,{projectId,teamMessages:[artifactMessage,answer]}])
    await page.reload()
    await see("Reviewed the timeline")
    const source = "#turn-"+artifactMessage
    assert.equal(await page.$(source+" summary[data-team-context]"),null)
    const toggle = await page.waitForSelector("#turn-"+answer+" summary[data-team-context]")
    assert.equal(await toggle.evaluate(el=>el.textContent),"Team context (1)")
    await toggle.focus()
    for(const key of ["Enter","Tab","Enter"])await page.keyboard.press(key)
    await page.waitForFunction(id=>document.activeElement.id==="turn-"+id,{},artifactMessage)
    assert.match(await page.$eval(source,el=>el.innerText),/Saved artifact · v1/)
    assert.equal(writes.length,3)
    assert.deepEqual(errors,[])
  } catch (e) {
    console.error({errors,writes,reviews,url:page.url(),screen:await page.evaluate(()=>document.body.innerText.slice(-900))})
    throw e
  }
})
