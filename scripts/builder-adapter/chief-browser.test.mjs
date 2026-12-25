import {test} from "node:test"
import assert from "node:assert/strict"
import puppeteer from "puppeteer-core"
import {benchmark} from "../../lib/factory/benchmark.ts"
import {turnKey} from "../../lib/chief-turn.ts"
import {workspace, projects, peer} from "./chief-fixture.mjs"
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
test("desktop Chief opens, revises and recovers a scoped handoff", {skip:!process.env.DOCK_CHIEF_BROWSER,timeout:180000}, async t=>{
  const {fixture,store,detailForUser,POST,db,ctx,session} = await startChief(t)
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
  const partner="Could you draft an unsent reply to Fir? No actions."
  const reply="Hello Fir, could we meet next week about the pilot?"
  const research="Compare Fir subscription prices in these listings. Do not delegate."
  const listings=[
    {title:"March bulletin",published_date:"2026-03-01",url:"https://example.org/pricing_(bar)",snippet:"Fir was $19 on 2026-03-01."},
    {title:"April bulletin",url:"https://example.org/april",snippet:"Trial $0 then $25 on 2026-04-01."},
  ]
  const calls=[]
  const disputed="https://example.org/disputed"
  fixture.search=async query=>query==="official" ? {results:[],note:"timeout"} : {results:[...listings,{url:disputed,snippet:"A trial only."}]}
  fixture.infer = async ({message,history,tools})=>{
    assert.deepEqual(JSON.parse(history[0].content),suite.cases[0].deals)
    assert.doesNotMatch(JSON.stringify(history),/Ash|Pine|Yew/)
    calls.push(message)
    if(message===partner||message===research)assert.equal(tools.stage_swarm_brief,undefined)
    if(message===partner)return {textStream:[reply],steps:[]}
    if(message===research){
      const toolResults=[]
      for(const query of ["pricing","official"]){
        const toolCallId="search-"+query
        const output=await tools.web_search.execute({query},{toolCallId,messages:[]})
        toolResults.push({toolName:"web_search",output,toolCallId})
      }
      const text=[
        "The two listings disagree. The official source timed out, so current pricing is uncertain.",
        "| Listing | Terms |","| --- | --- |",
        ...listings.map(r=>"| ["+r.title+"]("+r.url+") | "+r.snippet+" |"),
        "Unconfirmed: [unsupported](https://example.org/invented)",
        "[src99]("+disputed+")[src3]("+disputed+")",
      ].join("\n")
      return {textStream:[text],steps:[{toolResults,content:[],finishReason:"stop"}]}
    }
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
  const errors=[],writes=[],sends=[]
  let viewer=ctx, mismatchedMode=false, drop=null
  const newer="Hold this for me. Check with operations before replying."
  const composer='textarea[placeholder^="Message"]'
  const editor='textarea[aria-label="Working draft"]'
  const inputIs=(selector,value)=>page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},selector,value)
  const replace=async(selector,text)=>{
    await page.focus(selector)
    await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control")
    if(text)await page.keyboard.sendCharacter(text)
    else await page.keyboard.press("Backspace")
    await inputIs(selector,text)
  }
  const dropped=[]
  // Earlier navigation can cancel another stream. Count only injected faults.
  const injected=new WeakSet()
  const firstDrop=new Promise(resolve=>{
    page.on("requestfailed",q=>{
      if(!injected.has(q))return
      dropped.push(q.failure()?.errorText)
      resolve()
    })
  })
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
    if(s==="/api/chat/stream"){
      const body=JSON.parse(q.postData())
      sends.push(body.messages.filter(m=>m.role==="user").at(-1).id)
      const fault=drop
      if(fault)injected.add(q)
      drop=null
      if(fault==="before")return q.abort("failed")
      const response=await POST(req)
      if(fault==="after"){
        // Let the real route finish writing both rows. The browser never
        // receives the stream. Compose a newer revision before dropping it.
        assert.equal(response.status,200)
        await response.text()
        await inputIs(composer,"")
        await replace(composer,newer)
        return q.abort("failed")
      }
      return respond(response)
    }
    if(s.startsWith("/api/inbox/artifacts/"))return respond(await artifact[method](req,{params:Promise.resolve({id:s.split("/").at(-1)})}))
    if(method!=="GET")throw Error("Unexpected write "+s)
    if(s==="/api/conversations/"+id || s==="/api/conversations/"+second.id){
      const detail=await detailForUser(viewer,s.split("/").at(-1))
      if(mismatchedMode)detail.draftScope={...detail.draftScope,mode:"local"}
      return json(detail)
    }
    if(s==="/api/conversations")return json([{id,title:"Partner pipeline",projectId,agent:"vic",updatedAt:Date.now()}])
    if(s.startsWith("/api/briefs/"))return json(await getBrief(viewer.supabase,s.split("/").at(-1)))
    if(s==="/api/workspace")return json({viewerId:viewer.userId,workspaceId:workspace,projects:[{id:projectId,name:"Partnerships"},{id:other,name:"Launch"}],chief:{id:"chief",displayName:"Chief",role:"Chief of Staff",runtimeAgent:"vic"}})
    if(s==="/api/setup/status")return json({userName:"Alex"})
    if(s==="/api/swarm/weekly")return json({projects:[]})
    if(s==="/api/approvals")return json({cards:[]})
    if(s==="/tinker/overview")return json({crew:[]})
    return json([])
  }
  page.on("request",q=>handle(q).catch(e=>{errors.push(String(e));return q.abort()}))
  const size=width=>page.setViewport({width,height:width===890?620:900})
  const send=async text=>{await page.waitForSelector(composer);await page.focus(composer);await page.keyboard.sendCharacter(text);await page.keyboard.press("Enter")}
  const button=async text=>(await page.waitForFunction(label=>[...document.querySelectorAll("button")].reverse().find(b=>!b.disabled&&b.innerText.includes(label)),{},text)).asElement()
  const openStationVersion=async version=>{
    const before=writes.length
    const control=await page.waitForFunction(v=>[...document.querySelectorAll("[data-ws-panel] .ws-sources button")]
      .find(b=>!b.disabled && b.innerText.trim().endsWith("· v"+v)),{},version)
    const request=page.waitForRequest(req=>req.method()==="GET" && new URL(req.url()).pathname.startsWith("/api/inbox/artifacts/"))
    await control.asElement().click()
    const url=new URL((await request).url())
    assert.equal(url.search,"?version="+version)
    const modal='dialog[open][data-pinned-version="'+version+'"]'
    await page.waitForFunction(selector=>document.querySelector(selector+" iframe")?.srcdoc.includes("Partner forecast"),{},modal)
    assert.equal(await page.$eval(modal+" iframe",el=>el.srcdoc.includes("Last contact")),version===2)
    assert.equal(await page.$eval(modal,d=>!!d.querySelector("form,select,textarea,input")),false)
    await page.keyboard.press("Escape")
    await page.waitForSelector("dialog[open]",{hidden:true})
    assert.equal(writes.length,before)
    return url.pathname
  }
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
    const stationPath=await openStationVersion(1)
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
    await t.test("reopen exact read-only versions or deliberately review latest",async()=>{
      const before = writes.length
      const reads = []
      const record = req => {
        const url = new URL(req.url())
        if(req.method()==="GET" && url.pathname.startsWith("/api/inbox/artifacts/")) reads.push(url)
      }
      page.on("request",record)
      try {
        for(const width of [890,1099,1100,1440]){
          await size(width)
          for(const version of [1,2]){
            const open=await button("Open v"+version)
            await open.scrollIntoView()
            assert.ok(await open.evaluate(el=>{
              const r=el.getBoundingClientRect()
              return r.left>=0 && r.right<=innerWidth && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
            }),"Version control at "+width)
            await open.click()
            await page.waitForFunction(v=>{
              const d=document.querySelector("dialog[open][data-pinned-version]")
              return d?.dataset.pinnedVersion===String(v) && d.querySelector("iframe")?.srcdoc.includes("Partner forecast")
            },{},version)
            assert.equal(reads.at(-1).searchParams.get("version"),String(version))
            const state=await page.$eval("dialog[open]",d=>({
              text:d.innerText, writable:!!d.querySelector("form,select,textarea,input"),
              revised:d.querySelector("iframe").srcdoc.includes("Last contact")
            }))
            assert.match(state.text,/Read-only/)
            assert.equal(state.writable,false)
            assert.equal(state.revised,version===2)
            await page.keyboard.press("Escape")
            await page.waitForSelector("dialog[open]",{hidden:true})
          }
        }
        assert.equal(await openStationVersion(2),stationPath)
        assert.equal(new Set(reads.map(url=>url.pathname)).size,1)
        assert.ok(reads.every(url=>url.searchParams.has("version")))
        await (await button("Saved artifact · v1")).click()
        await page.waitForSelector(note)
        assert.ok(await page.$eval("dialog iframe",el=>el.srcdoc.includes("Last contact")))
        assert.equal(reads.at(-1).search,"")
        await page.keyboard.press("Escape")
        await inputIs(composer,delegate)
        assert.equal(writes.length,before)
      } finally { page.off("request",record) }
    })
    // Lose the assistant insert after the proposal commits. Reopening must
    // reconstruct the card from the proposal, without resubmitting anything.
    await db.query(`
      create function fail_reply() returns trigger language plpgsql as $$
      begin if new.role='assistant' then raise exception 'interrupted'; end if; return new; end; $$;
      create trigger interrupt before insert on messages for each row execute function fail_reply();
    `)
    // The unsent text survives revision and reload. Only Enter sends it.
    await inputIs(composer,delegate)
    assert.equal(sends.length,2)
    await page.focus(composer)
    await page.keyboard.press("Enter")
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
    await t.test("a lost reply cannot erase newer text, resend, or move a private draft",async()=>{
      drop="after"
      await send(partner)
      await inputIs(composer,newer)
      await firstDrop
      await page.waitForFunction(()=>!document.body.innerText.includes("Waiting for Chief"))
      assert.deepEqual(dropped,["net::ERR_FAILED"])
      await page.reload()
      await inputIs(composer,newer)
      await page.waitForFunction(text=>document.body.innerText.includes(text),{},reply)
      await page.waitForFunction(()=>!/(Checking delivery|Delivery unconfirmed|Retry same message)/.test(document.body.innerText))
      assert.ok(await page.evaluate(()=>document.body.innerText.includes("On this device")))
      assert.equal(sends.length,4)
      assert.match(sends.at(-1),/^[0-9a-f]{8}-[0-9a-f-]{27}$/)
      const key=turnKey("request",workspace,ctx.userId,id,sends.at(-1))
      const rows=await db.query("select id,meta from messages where conversation_id=$1 and role='user' and content=$2",[id,partner])
      assert.equal(rows.rowCount,1)
      assert.equal(rows.rows[0].id,key)
      assert.equal(rows.rows[0].meta.turnOwner,ctx.userId)
      assert.equal(rows.rows[0].meta.projectId,projectId)
      const responseId=turnKey("response",key)
      assert.equal((await db.query("select id from messages where id=$1 and content=$2",[responseId,reply])).rowCount,1)
      const edited="Hello Fir, would Tuesday at 3 work? Please bring the pilot timeline."
      const edit=async expected=>{
        // After reload there are several Edit draft buttons. Bind the control
        // to the answer and activate it by keyboard while the log settles.
        const action=await page.waitForFunction(answer=>[...document.querySelectorAll("button")].find(b=>
          b.innerText==="Edit draft" && !b.disabled && b.parentElement.parentElement.innerText.includes(answer)
        ),{},reply)
        await action.asElement().press("Enter")
        await inputIs(editor,expected)
      }
      await edit(reply)
      await replace(editor,edited)
      await page.click('[aria-label="Close draft"]')
      await page.reload()
      await inputIs(composer,newer)
      await edit(edited)
      await snap("working-copy")
      await page.click('[aria-label="Close draft"]')
      assert.equal((await db.query("select id from messages where content=any($1)",[[newer,edited]])).rowCount,0)
      // A second member can read the shared conversation, never this user's edits.
      viewer={...ctx,userId:peer,role:"member",isOwner:false,supabase:session("authenticated",peer)}
      await page.reload()
      await edit(reply)
      assert.equal(await page.$eval(composer,el=>el.value),"")
      viewer=ctx
      mismatchedMode=true
      await page.reload()
      await edit(reply)
      assert.equal(await page.$eval(composer,el=>el.value),"")
      mismatchedMode=false
      await page.goto(origin+"/assistant?id="+second.id)
      await button("Edit draft")
      assert.equal(await page.$eval(composer,el=>el.value),"")
      await page.goto(origin+"/assistant?id="+id)
      await inputIs(composer,newer)
      await edit(edited)
      page.once("dialog",dialog=>dialog.accept())
      await (await button("Discard edits")).click()
      await page.reload()
      await inputIs(composer,newer)
      await edit(reply)
      await page.click('[aria-label="Close draft"]')
      assert.equal(sends.length,4)
      assert.equal(calls.filter(m=>m===partner).length,1)
    })
    await t.test("a dropped request retries explicitly with its original key and citations reopen",async()=>{
      await replace(composer,research)
      drop="before"
      await page.focus(composer)
      await page.keyboard.press("Enter")
      await button("Retry same message")
      await page.reload()
      const retry=await button("Retry same message")
      assert.equal(sends.length,5)
      assert.equal((await db.query("select id from messages where content=$1",[research])).rowCount,0)
      assert.equal(await page.evaluate(()=>document.body.innerText.includes("Restore text")),false)
      await retry.click()
      await page.waitForSelector("[data-source-receipts]")
      assert.equal(sends.length,6)
      assert.deepEqual(dropped,["net::ERR_FAILED","net::ERR_FAILED"])
      assert.equal(sends[4],sends[5])
      assert.notEqual(sends[4],sends[3])
      await page.reload()
      await page.waitForSelector("[data-source-receipts]")
      for(const width of [890,1099,1100,1440]){
        await size(width)
        await page.$eval("[data-source-receipts]",el=>el.scrollIntoView({block:"center"}))
        await snap("research-"+width)
        const sources=await page.$eval("[data-source-receipts]",el=>({
          text:el.innerText,
          quotes:[...el.querySelectorAll("blockquote")].map(b=>b.textContent),
          links:[...el.querySelectorAll("a")].map(a=>[a.href,a.rel]),
          fits:el.scrollWidth<=el.clientWidth+1,
        }))
        assert.ok(sources.fits)
        assert.match(sources.text,/Claims unchecked/i)
        assert.match(sources.text,/Coverage is incomplete/i)
        assert.match(sources.text,/Published Mar 1, 2026/)
        assert.match(sources.text,/Publication date unknown/)
        assert.equal(sources.links.length,2)
        for(const {snippet,url} of listings){
          assert.ok(sources.quotes.some(q=>q.includes(snippet)))
          assert.ok(sources.links.some(([href,rel])=>href===url&&rel.includes("noreferrer")&&rel.includes("noopener")))
        }
        const table=await page.$eval('[data-answer] table:has(a[href="https://example.org/april"])',el=>({
          headers:[...el.querySelectorAll("thead th[scope=col]")].map(th=>th.textContent),
          rows:[...el.querySelectorAll("tbody tr")].map(tr=>{
            const anchor=tr.cells[0].querySelector("a")
            return [anchor?.textContent,anchor?.href,anchor?.target,anchor?.relList.contains("noopener"),
              anchor?.relList.contains("noreferrer"),tr.cells[1].textContent]
          }),
          prose:el.closest("[data-answer]").innerText,
        }))
        assert.deepEqual(table.headers,["Listing","Terms"])
        assert.deepEqual(table.rows,listings.map(r=>[r.title,r.url,"_blank",true,true,r.snippet]))
        assert.ok(table.prose.includes("unsupported (source unavailable)"))
        assert.ok(!table.prose.includes("https://example.org/invented"))
        assert.equal(await page.$('a[href="https://example.org/invented"]'),null)
        assert.equal(await page.$('a[href="'+disputed+'"]'),null)
        for(const link of await page.$$("[data-source-receipts] a")){
          await link.scrollIntoView()
          assert.ok(await link.evaluate(el=>{
            const r=el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
          }))
        }
      }
      assert.equal(calls.filter(m=>m===research).length,1)
      assert.equal(sends.length,6)
      assert.equal((await db.query("select * from project_briefs")).rowCount,1)
      assert.equal((await db.query("select * from task_runs")).rowCount,0)
      assert.equal(writes.length,7)
    })
    await t.test("attachments stay out of device storage and require a reattach decision",async()=>{
      const marker="attachment-only-sentinel"
      await replace(composer,"Unsent note for Fir")
      const attach=()=>page.$eval('input[type=file]',(input,marker)=>{
        const files=new DataTransfer()
        files.items.add(new File([marker],"private-fixture.txt",{type:"text/plain"}))
        input.files=files.files
        input.dispatchEvent(new Event("change",{bubbles:true}))
      },marker)
      await attach()
      await page.waitForSelector('button[aria-label="Remove private-fixture.txt"]')
      const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))
      assert.ok(!stored.includes(marker)&&!stored.includes("private-fixture.txt"))
      await page.reload()
      await inputIs(composer,"Unsent note for Fir")
      const skip=await button("continue without files")
      await page.focus(composer)
      await page.keyboard.press("Enter")
      await skip.click()
      assert.equal(sends.length,6)
      assert.equal(writes.length,7)
      await attach()
      await page.waitForSelector('button[aria-label="Remove private-fixture.txt"]')
      drop="before"
      await page.focus(composer)
      await page.keyboard.press("Enter")
      await button("Restore as new draft")
      await page.reload()
      const restore=await button("Restore as new draft")
      const warning=await page.evaluate(()=>document.body.innerText)
      assert.match(warning,/may duplicate work/)
      assert.doesNotMatch(warning,/Retry same message/)
      await replace(composer,newer)
      page.once("dialog",d=>d.dismiss())
      await restore.click()
      await inputIs(composer,newer)
      assert.equal(sends.length,7)
      assert.equal(writes.length,8)
      assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),marker))
    })
    assert.deepEqual(errors,[])
  } catch(e) {
    console.log(errors,writes,await page.evaluate(()=>document.body.innerText.slice(-850)))
    throw e
  }
})
