import {test} from "node:test"
import assert from "node:assert/strict"
import puppeteer from "puppeteer-core"
import {benchmark} from "../../lib/factory/benchmark.ts"
import {workspace, projects} from "./chief-fixture.mjs"
import {startChief} from "./chief-stream-fixture.mjs"

// Run only against a local build with the session middleware omitted. Every API
// request is intercepted. Never substitute a production URL or browser profile.
const origin = "http://127.0.0.1:3457"
const {suite} = benchmark()
function pipeline(revised) {
  const rows = [...suite.cases[0].deals].sort((a,b)=>b[2]-a[2])
  const forecast = rows.reduce((sum,r)=>sum+r[2]*r[3],0)
  const cells = rows.map(([name,stage,value,p,date]) =>
    `<tr class="${stage}"><td>${name}<td>${stage}<td>$${value}<td>${100*p}%${revised?
      "<td>"+date+"<td>"+((Date.parse(suite.today)-Date.parse(date))/86400000>=14?"Follow up":"Current"):""}</tr>`).join("")
  return `<!doctype html><html><body><style>body{font:16px/1.6 system-ui;color:#163744;background:#faf8f2;padding:4%}
    h1{font:34px Georgia}table{width:100%;text-align:left;border-collapse:collapse}th,td{padding:10px;border-bottom:1px solid #d7d7ce}
    body:has(#leads:checked) .won{display:none}</style>
    01 MARCH 2026<h1>Partner forecast · $${forecast}</h1><label><input type="checkbox" id="leads"> Leads only</label>
    <table><thead><tr><th>Partner<th>Stage<th>Value<th>Odds${revised?"<th>Last contact<th>Status":""}</thead><tbody>${cells}</tbody></table></body></html>`
}
test("desktop Chief opens, revises and recovers a scoped handoff", {skip:!process.env.DOCK_CHIEF_BROWSER}, async t=>{
  const {fixture,store,detailForUser,POST,db,ctx} = await startChief(t)
  const artifact = await import("../../app/api/inbox/artifacts/[id]/route.ts")
  const {getBrief} = await import("../../lib/briefs-store.ts")
  const [projectId,other] = projects
  const {id} = await store.createAssistantConversation(ctx,{projectId,title:"Partner pipeline"})
  const second = await store.createAssistantConversation(ctx,{projectId:other})
  for (const [i,key] of [id,second.id].entries()) {
    await store.appendAssistantMessage(ctx,key,{agent:"vic",role:"user",content:JSON.stringify(suite.cases[i].deals)})
    await store.appendAssistantMessage(ctx,key,{agent:"vic",role:"assistant",content:"I have the three partner records for this project."})
  }
  const delegate = "Stage one proposed brief for Growth to draft a follow-up for Fir. Do not send it."
  fixture.infer = async ({message,history,tools})=>{
    assert.deepEqual(JSON.parse(history[0].content),suite.cases[0].deals)
    assert.doesNotMatch(JSON.stringify(history),/Ash|Pine|Yew/)
    let text = ""
    if (message===delegate) {
      assert.ok((await tools.stage_swarm_brief.execute({goal:"Draft a follow-up for Fir",budgetCents:5,
        assignments:[{agentKey:"growth",prompt:"Prepare an unsent draft for Fir."}]})).ok)
    } else if (message===suite.prompts[0]) text = '```html title="Partner pipeline"\n'+pipeline(false)+'\n```'
    else {
      const [fir,oak,elm]=JSON.parse(history[0].content)
      const days=row=>(Date.parse(suite.today)-Date.parse(row[4]))/86400000
      const stale=[fir,oak,elm].filter(row=>days(row)>=14).map(row=>row[0])
      text = `**${stale.join(" and ")} need follow-up.** Fir reached ${days(fir)} days today. Oak was contacted ${days(oak)} days ago and is still current.`
    }
    return {textStream:[text],steps:[]}
  }
  fixture.revise = (_ctx,source,note)=>{
    assert.equal(source,pipeline(false))
    assert.equal(note,suite.prompts[1])
    return pipeline(true)
  }
  const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]})
  t.after(()=>browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  const errors=[],writes=[]
  page.on("pageerror",e=>errors.push(e.message))
  await page.setRequestInterception(true)
  async function handle(q){
    const u=new URL(q.url()),s=u.pathname,method=q.method()
    if(["data:","about:","blob:"].includes(u.protocol))return q.continue()
    if(u.origin!==origin)return q.abort()
    if(!/^\/(api|tinker)(\/|$)/.test(s))return q.continue()
    const json=data=>q.respond({status:200,contentType:"application/json",body:JSON.stringify(data)})
    if(method!=="GET")writes.push(s)
    const req=new Request(u,{method,headers:{origin,"content-type":"application/json"},body:q.postData()})
    const respond=async r=>q.respond({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()})
    if(s==="/api/chat/stream")return respond(await POST(req))
    if(s.startsWith("/api/inbox/artifacts/"))return respond(await artifact[method](req,{params:Promise.resolve({id:s.split("/").at(-1)})}))
    if(method!=="GET")throw Error("Unexpected write "+s)
    if(s==="/api/conversations/"+id)return json(await detailForUser(ctx,id))
    if(s==="/api/conversations")return json([{id,title:"Partner pipeline",projectId,agent:"vic",updatedAt:Date.now()}])
    if(s.startsWith("/api/briefs/"))return json(await getBrief(fixture.client,s.split("/").at(-1)))
    if(s==="/api/workspace")return json({workspaceId:workspace,projects:[{id:projectId,name:"Partnerships"},{id:other,name:"Launch"}],chief:{id:"chief",displayName:"Chief",role:"Chief of Staff",runtimeAgent:"vic"}})
    if(s==="/api/setup/status")return json({userName:"Alex"})
    if(s==="/api/swarm/weekly")return json({projects:[]})
    if(s==="/api/approvals")return json({cards:[]})
    if(s==="/tinker/overview")return json({crew:[]})
    return json([])
  }
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  const size=width=>page.setViewport({width,height:width===890?620:900})
  const composer='textarea[placeholder^="Message"]'
  const send=async text=>{await page.waitForSelector(composer);await page.focus(composer);await page.keyboard.sendCharacter(text);await page.keyboard.press("Enter")}
  const button=async text=>(await page.waitForFunction(label=>[...document.querySelectorAll("button")].reverse().find(b=>!b.disabled&&b.innerText.includes(label)),{},text)).asElement()
  const snap=async name=>{
    await new Promise(r=>setTimeout(r,350))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.CHIEF_PROOF)await page.screenshot({path:process.env.CHIEF_PROOF+"/"+name+".png"})
  }
  try {
    await size(890)
    await page.goto(origin+"/assistant?id="+id)
    await send("Which partners need attention as of March 1?")
    await page.waitForFunction(()=>document.body.innerText.includes("14 days today"))
    for (const width of [890,1099,1100,1440]) {
      await size(width)
      await new Promise(r=>setTimeout(r,400))
      await (await button("Edit draft")).click()
      await page.waitForFunction(()=>[...document.querySelectorAll("textarea")].some(x=>x.value.includes("14 days today")))
      await snap("draft-"+width)
      await page.click('[aria-label="Close draft"]')
    }
    assert.equal(writes.length,1)
    await send(suite.prompts[0])
    await button("Saved artifact · v1")
    await page.focus(composer)
    await page.keyboard.sendCharacter(delegate)
    await (await button("Saved artifact · v1")).click()
    const note='dialog textarea'
    await page.waitForSelector(note)
    await page.focus(note);await page.keyboard.sendCharacter(suite.prompts[1])
    await page.keyboard.down("Control");await page.keyboard.press("Enter");await page.keyboard.up("Control")
    await page.waitForFunction(()=>document.querySelector("dialog iframe")?.srcdoc.includes("Last contact"))
    const frame=await (await page.waitForSelector('dialog iframe')).contentFrame()
    await frame.waitForSelector("#leads")
    const names=()=>frame.evaluate(()=>[...document.querySelectorAll("tbody tr")].filter(r=>r.offsetHeight).map(r=>r.cells[0].textContent))
    assert.deepEqual(await names(),suite.cases[0].sorted)
    await frame.click("#leads")
    assert.deepEqual(await names(),suite.cases[0].leads)
    await frame.click("#leads")
    assert.deepEqual(await frame.evaluate(()=>[...document.querySelectorAll("tbody tr")].filter(r=>r.textContent.includes("Follow up")).map(r=>r.cells[0].textContent)),["Fir","Elm"])
    assert.equal(await frame.$eval("h1",el=>el.textContent),"Partner forecast · $520")
    await snap("revision")
    await page.keyboard.press("Escape")
    await button("Saved artifact · v2")
    assert.equal(await page.$eval(composer,el=>el.value),delegate)
    await page.reload()
    await button("Saved artifact · v2")
    await snap("return")
    // Lose the assistant insert after the proposal commits. Reopening must
    // reconstruct the card from the proposal, without resubmitting anything.
    await db.query(`
      create function fail_reply() returns trigger language plpgsql as $$
      begin if new.role='assistant' then raise exception 'interrupted'; end if; return new; end; $$;
      create trigger interrupt before insert on messages for each row execute function fail_reply();
    `)
    await send(delegate)
    await page.waitForSelector('a[href^="/work?brief="]')
    await db.query("drop trigger interrupt on messages")
    assert.ok(!await page.evaluate(()=>document.body.innerText.includes("Restore draft")))
    await page.reload()
    const {rows:[brief],rowCount}=await db.query("select * from project_briefs")
    assert.equal(rowCount,1)
    assert.equal(brief.state,"proposed")
    assert.equal(brief.project_id,projectId)
    assert.equal((await db.query("select * from task_runs")).rowCount,0)
    await page.waitForSelector('a[href="/work?brief='+brief.id+'"]')
    assert.match(await page.evaluate(()=>document.body.innerText),/Recovered a pending proposal/)
    await snap("proposal")
    // Simulate a decision made in Work with the assistant receipt still absent.
    await db.query("update project_briefs set state='cancelled' where id=$1",[brief.id])
    await page.reload()
    await page.waitForSelector('a[href="/work?brief='+brief.id+'"]')
    const decided=await page.evaluate(()=>document.body.innerText)
    assert.match(decided,/already decided/)
    assert.doesNotMatch(decided,/No saved reply|Approve in background|Recovered a pending proposal/)
    await snap("decided")
    const saved=(await detailForUser(ctx,id)).messages.filter(m=>m.meta?.artifactId)
    assert.deepEqual(saved.map(m=>m.meta.artifactVersion),[1,2])
    assert.equal(saved[0].meta.artifactId,saved[1].meta.artifactId)
    assert.deepEqual(writes,["/api/chat/stream","/api/chat/stream","/api/inbox/artifacts/"+saved[0].meta.artifactId,"/api/chat/stream"])
    assert.deepEqual(errors,[])
  } catch(e) {
    console.log(errors,writes,await page.evaluate(()=>document.body.innerText.slice(-850)))
    throw e
  }
})
