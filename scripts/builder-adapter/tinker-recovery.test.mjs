// Run the real Tinker route, queue, worker, and sandbox. Only auth, model
// responses, and external integrations are stubbed; no hosted credentials.
import { test } from "node:test"
import { randomUUID } from "node:crypto"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import puppeteer from "puppeteer-core"
import { owner, peer } from "./chief-fixture.mjs"
import { setupTinker } from "./specialist-fixture.mjs"
import { calculator } from "./quote-fixture.mjs"

const scope="a".repeat(64)

async function harness(t) {
  const {api,db,fx,session,admin,ctx}=await setupTinker(t)
  const calls=[],replies=[]
  fx.generate=async (prompt,retries)=>{
    calls.push(JSON.parse(prompt))
    assert.equal(retries,0)
    await fx.beforeReply?.(calls.length)
    return {text:replies.shift(),steps:[]}
  }
  const post=async body=>api.tinker(new Request("http://127.0.0.1/tinker/runs",{method:"POST",body:JSON.stringify(body)}))
  const build=async (parentRunId,keyed=true)=>{
    const prompt=parentRunId?"Add a discount to this quote":"Build a saved quote calculator at $12.50 per unit"
    const response=await post({action:"build",...(keyed?{scope,approvalId:randomUUID()}:{}),input:{prompt,budgetCents:30,parentRunId}})
    assert.equal(response.status,202)
    return (await response.json()).runId
  }
  const tick=async (workerId="worker")=>api.runTick(session("service_role",owner),{workerId,maxRuns:1,deadlineMs:Date.now()+60000})
  const run=id=>api.getRun(admin,id)
  const expire=id=>db.query("update task_runs set lease_until=now()-interval '1 minute' where id=$1",[id])
  return {api,db,ctx,fx,admin,calls,replies,post,build,tick,run,expire}
}

// Use the saved run route from the real embedded canvas. Intercept all
// browser requests; the board is in memory, not a second source of HTML.
async function useQuote(t,post,base,revision) {
  const canvas=readFileSync("app/tinker/canvas.html","utf8")
    .replace("/*BOARD*/",()=>readFileSync("app/tinker/sync.mjs","utf8").replace("export function syncCanvas","function syncCanvas"))
    .replace("/*SCOPE*/null",JSON.stringify(scope))
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(10000)
  const origin="http://127.0.0.1",errors=[]
  await page.setRequestInterception(true)
  async function handle(q) {
    const url=new URL(q.url())
    if(url.origin!==origin)return q.abort()
    const html=body=>q.respond({status:200,contentType:"text/html",body})
    if(url.pathname==="/")return html('<iframe width="700" height="500" src="/tinker?thread=quote"></iframe>')
    if(url.pathname==="/tinker")return html(canvas)
    if(url.pathname==="/tinker/preview-check")return q.respond({status:204})
    if(q.method()!=="POST")return q.abort()
    const body=JSON.parse(q.postData())
    if(url.pathname==="/tinker/board")return q.respond({status:200,contentType:"application/json",
      body:JSON.stringify({scope,revision:body.revision+(body.action==="save"?1:0)})})
    assert.equal(url.pathname,"/tinker/runs")
    assert.equal(body.action,"open")
    const response=await post(body)
    return q.respond({status:response.status,contentType:"application/json",body:await response.text()})
  }
  page.on("pageerror",e=>errors.push(e.message))
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  await page.goto(origin)
  const board=page.mainFrame().childFrames()[0]
  const open=async id=>{
    await board.waitForFunction(()=>canvasSynced)
    await page.evaluate((experiment,scope)=>frames[0].postMessage({action:"focus",experiment,scope},location.origin),id,scope)
    await board.waitForFunction(id=>board.items.find(c=>c.id===readingId)?.runId===id,{},id)
    const card=await board.waitForSelector(".card.current iframe")
    assert.equal(await card.evaluate(el=>el.getAttribute("sandbox")),"allow-scripts")
    const frame=await card.contentFrame()
    await frame.waitForSelector("#units")
    return frame
  }
  const first=await open(base)
  await first.type("#units","8")
  assert.equal(await first.$eval("output",el=>el.value),"$100.00")
  await board.waitForFunction(()=>board.items[0].appState && JSON.parse(board.items[0].appState).units===8)
  const second=await open(revision)
  assert.equal(await second.$eval("#units",el=>el.value),"8")
  await second.type("#discount","10")
  assert.equal(await second.$eval("output",el=>el.value),"$90.00")
  assert.equal(await first.$eval("output",el=>el.value),"$100.00")
  assert.deepEqual(await board.evaluate(()=>board.items.map(c=>c.version)),[1,2])
  assert.deepEqual(errors,[])
}

test("lost final write acknowledgement still opens both calculator versions; each generation is metered once locally",async t=>{
  const {db,ctx,build,tick,run,post,calls,replies}=await harness(t)
  // Observe *every* visible debit, not just the final balance. In particular
  // there must never be a charged final response without usable output.
  await db.query(`
    create table debits(id uuid, cents int, status text, output text);
    grant insert on debits to service_role;
    create function track_debits() returns trigger language plpgsql as $$
      begin insert into debits values(new.id,new.spent_cents,new.status,new.output); return new; end $$;
    create trigger audit_debits after update of spent_cents on task_runs
      for each row when(old.spent_cents is distinct from new.spent_cents) execute function track_debits();`)
  const base=await build()
  replies.push("SAVE: Quantity",calculator(false))
  assert.deepEqual((await tick()).outcomes,[{runId:base,outcome:"succeeded"}])
  assert.equal((await run(base)).spentCents,6)
  assert.equal(calls.length,2)
  const id=await build(base)
  replies.push("SAVE: Preserve quantity",calculator(true))
  // Fail the reply *after* PostgREST committed the revision.
  let lost=0
  const fetchLocal=globalThis.fetch
  const fault=t.mock.method(globalThis,"fetch",async (url,init)=>{
    const response=await fetchLocal(url,init)
    if(init?.method==="PATCH" && response.ok && new URL(url).pathname==="/task_runs" &&
        JSON.parse(init.body).status==="succeeded" && !lost){
      await response.text()
      lost++
      throw Error("fixture: acknowledgement lost")
    }
    return response
  })
  const outcome=await tick()
  fault.mock.restore()
  assert.equal(lost,1)
  assert.deepEqual(outcome.outcomes,[{runId:id,outcome:"succeeded"}])
  assert.equal((await tick("replacement")).claimed,0)
  for (const runId of [base,id]){
    assert.deepEqual((await db.query("select cents,status,output from debits where id=$1 order by cents",[runId])).rows,[
      {cents:3,status:"running",output:null},{cents:6,status:"succeeded",output:calculator(runId===id)},
    ])
  }
  assert.equal((await run(id)).spentCents,6)
  assert.equal(calls.length,4)
  assert.equal(calls[3].source,calculator(false))
  const result=await (await post({action:"open",runId:id})).json()
  assert.equal(result.parentRunId,base)
  assert.equal(result.html,calculator(true))
  const events=await db.query("select kind,data from task_run_events where run_id=$1",[id])
  assert.equal(events.rows.filter(r=>r.kind==="tinker_build").length,2)
  assert.equal(events.rows.filter(r=>r.kind==="completed").length,1)
  assert.doesNotMatch(JSON.stringify(events.rows),/<!doctype|Supply quote|Add a discount/i)
  ctx.userId=peer
  assert.equal((await post({action:"open",runId:id})).status,400)
  ctx.userId=owner
  await useQuote(t,post,base,id)
})

test("expired lease can resume before dispatch but not after an uncertain call, even with a reused worker id",async t=>{
  const {build,tick,run,post,calls,replies,api,admin,expire,fx}=await harness(t)
  const first=await build()
  replies.push("SAVE: Quantity",calculator(false))
  assert.equal((await api.claimNext(admin,"worker")).id,first)
  await expire(first)
  assert.deepEqual((await tick()).outcomes,[{runId:first,outcome:"succeeded"}])
  assert.equal((await run(first)).attempts,2)
  assert.equal(calls.length,2)

  const id=await build(first)
  replies.push("SAVE: Preserve quantity",calculator(true))
  let reclaimed
  fx.beforeReply=async n=>{
    if (n!==4) return
    await expire(id)
    reclaimed=await api.claimNext(admin,"worker")
  }
  await tick()
  assert.equal(reclaimed.id,id)
  assert.equal(reclaimed.attempts,2)
  assert.equal((await run(id)).status,"leased")
  assert.equal((await run(id)).spentCents,3)
  const result=await api.processRun(admin,reclaimed,{workerId:"worker",maxRuns:1,deadlineMs:Date.now()+60000})
  assert.match(result,/^failed/)
  assert.equal(calls.length,4)
  assert.equal((await run(id)).status,"failed")
  assert.equal((await run(id)).spentCents,3)
  assert.equal((await post({action:"open",runId:id})).status,400)
  assert.equal((await run(first)).output,calculator(false))
})

test("legacy dispatch with no cost yet cannot be retried, and no owner can inject a dispatch",async t=>{
  const {build,tick,run,calls,api,admin,expire,ctx}=await harness(t)
  const id=await build(undefined,false)
  const event={run_id:id,kind:"tinker_build",data:{stage:"chief",chief:"vic",coder:"builder",parentRunId:null}}
  assert.equal((await ctx.supabase.from("task_run_events").insert(event)).error?.code,"42501")
  assert.equal((await api.claimNext(admin,"worker")).id,id)
  assert.equal((await admin.from("task_run_events").insert(event)).error,null)
  await expire(id)
  await tick("next")
  assert.equal(calls.length,0)
  assert.equal((await run(id)).status,"failed")
  assert.equal((await run(id)).spentCents,0)
})

test("an invalid draft allows one distinct repair; a lost event after success cannot wipe the output",async t=>{
  const {db,build,tick,run,calls,replies}=await harness(t)
  const id=await build()
  await db.query(`create function interrupt_event() returns trigger language plpgsql as $$
    begin raise exception 'fixture: post-commit interruption'; end $$;
    create trigger interrupt after insert on task_run_events for each row when(new.kind='completed') execute function interrupt_event();`)
  replies.push("SAVE: Quantity","Incomplete",calculator(false))
  assert.deepEqual((await tick()).outcomes,[{runId:id,outcome:"succeeded"}])
  assert.equal(calls.length,3)
  assert.equal((await run(id)).spentCents,9)
  assert.equal((await run(id)).status,"succeeded")
  assert.equal((await run(id)).output,calculator(false))
  assert.equal((await tick("next")).claimed,0)
})

test("a changed parent during inference cannot inherit another version’s HTML",async t=>{
  const {db,build,tick,run,post,calls,replies,fx}=await harness(t)
  const base=await build()
  replies.push("SAVE: Quantity",calculator(false))
  assert.deepEqual((await tick()).outcomes,[{runId:base,outcome:"succeeded"}])
  const revision=await build(base)
  replies.push("SAVE: Preserve quantity",calculator(true))
  fx.beforeReply=async n=>{
    if(n===4)await db.query(`update task_runs set payload=jsonb_set(payload,'{tinker,parentRunId}','null')
      where id=$1`,[revision])
  }
  await tick()
  const revised=await run(revision)
  assert.equal(calls.length,4)
  assert.equal(revised.payload.tinker.parentRunId,null)
  assert.equal(revised.status,"failed")
  assert.equal(revised.output,null)
  assert.equal((await post({action:"open",runId:revision})).status,400)
  assert.equal((await run(base)).output,calculator(false))
})

test("an edit with unchanged timestamp just before the final PATCH cannot take the generated document",async t=>{
  const {db,build,tick,run,calls,replies}=await harness(t)
  const id=await build()
  replies.push("SAVE: Quantity",calculator(false))
  let changed=false
  const fetchLocal=globalThis.fetch
  const fault=t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(init?.method==="PATCH" && new URL(url).pathname==="/task_runs" &&
        JSON.parse(init.body).status==="succeeded" && !changed){
      const before=await run(id)
      await db.query("update task_runs set payload=jsonb_set(payload,'{prompt}',to_jsonb('Different request'::text)) where id=$1",[id])
      changed=(await run(id)).updatedAt===before.updatedAt
    }
    return fetchLocal(url,init)
  })
  await tick()
  fault.mock.restore()
  assert.equal(changed,true)
  const row=await run(id)
  assert.equal(row.payload.prompt,"Different request")
  assert.equal(row.status,"failed")
  assert.equal(row.output,null)
  assert.equal(row.spentCents,3)
  assert.equal((await tick("replacement")).claimed,0)
  assert.equal(calls.length,2)
})

test("a server without row-version reads cannot start a model request",async t=>{
  const {build,tick,run,calls}=await harness(t)
  const id=await build()
  let blocked=0
  const fetchLocal=globalThis.fetch
  const fault=t.mock.method(globalThis,"fetch",async (url,init)=>{
    const dest=new URL(url)
    if(dest.pathname==="/task_runs" && dest.searchParams.get("select")?.includes("xmin")){
      blocked++
      return Response.json({code:"42703",message:"column unavailable"},{status:400})
    }
    return fetchLocal(url,init)
  })
  await tick()
  fault.mock.restore()
  assert.equal(blocked,1)
  assert.equal(calls.length,0)
  assert.equal((await run(id)).status,"failed")
  assert.equal((await run(id)).spentCents,0)
})

test("rollout: hold a legacy worker between start and dispatch; leave its unclaimed queue usable",async t=>{
  const {build,tick,run,calls,api,admin,expire,replies,fx}=await harness(t)
  const legacy=await build(undefined,false)
  assert.equal((await api.claimNext(admin,"old")).id,legacy)
  const event={run_id:legacy,kind:"started",data:{worker:"old",attempt:1}}
  assert.equal((await admin.from("task_run_events").insert(event)).error,null)
  await expire(legacy)
  const queued=await build(undefined,false)
  await tick("replacement")
  assert.equal((await run(legacy)).status,"failed")
  assert.equal(calls.length,0)
  replies.push("SAVE: Quantity",calculator(false))
  const leases=[]
  fx.beforeReply=async()=>leases.push(Date.parse((await run(queued)).leaseUntil)-Date.now())
  await tick("replacement")
  assert.equal((await run(queued)).status,"succeeded")
  assert.equal(leases.length,2)
  assert.ok(leases.every(ms=>ms>300_000))
  assert.equal(calls.length,2)
})

test("deployment gate: verify the exact hosted read against loopback without selecting customer data",async t=>{
  const {admin,build}=await harness(t)
  await build()
  const {default:config}=await import("../../next.config.ts")
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://store.invalid"
  process.env.SUPABASE_SERVICE_ROLE_KEY="fixture-key"
  const hits=[]
  const local=globalThis.fetch
  const override=t.mock.method(globalThis,"fetch",async (input,init)=>{
    const dest=new URL(input)
    if(dest.hostname==="127.0.0.1")return local(input,init)
    hits.push([dest,init])
    // Execute the read through the fixture's own loopback-only client.
    const {data,status}=await admin.from("task_runs").select(dest.searchParams.get("select"))
      .is("id",null).eq("xmin","1").limit(Number(dest.searchParams.get("limit")))
    return Response.json(data,{status})
  })
  await config("phase-production-build")
  process.env.VERCEL_ENV="production"
  await config("phase-production-server")
  assert.equal(hits.length,0)
  const result=await config("phase-production-build")
  assert.doesNotMatch(JSON.stringify(result),/fixture-key|store.invalid/)
  assert.equal(hits.length,1)
  const [[dest,init]]=hits
  assert.equal(dest.origin,"https://store.invalid")
  assert.equal(dest.pathname,"/rest/v1/task_runs")
  assert.equal(init.method,"GET")
  assert.equal(init.redirect,"error")
  assert.equal(init.cache,"no-store")
  assert.deepEqual(Object.fromEntries(dest.searchParams),{select:"xmin",id:"is.null",xmin:"eq.1",limit:"0"})
  process.env.VERCEL_ENV="preview"
  await config("phase-production-build")
  assert.equal(hits.length,2)
  process.env.VERCEL_ENV="production"
  for(const response of [()=>Response.json({message:"private"},{status:400}),()=>Response.json([{}]),()=>{throw Error("private")}]){
    override.mock.mockImplementation(response)
    await assert.rejects(config("phase-production-build"),{message:"Tinker store verification failed"})
  }
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  await assert.rejects(config("phase-production-build"),{message:"Tinker store verification failed"})
  process.env.VERCEL_ENV="preview"
  await config("phase-production-build")
  delete process.env.VERCEL_ENV
  process.env.VERCEL="1"
  await assert.rejects(config("phase-production-build"),{message:"Deployment environment unavailable"})
})
