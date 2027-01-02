import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { documentFrom, readRef } from "../lib/tinker/contract.ts"
import { isUuid } from "../lib/mcp-protocol.ts"

const read = name => readFileSync(new URL("../app/tinker/" + name, import.meta.url), "utf8")
const hash = input => createHash("sha256").update(input).digest("hex")
const runId = "e966bec6-4c90-47fd-a57e-5b9a71a56b01"
const html = '<!doctype html><html><body><button data-smoke onclick="this.textContent=2">1</button><script>let x=0</script></body></html>'
const body = { conversationId: "thread", scope:hash("fixture"), runId, htmlHash: hash(html), passed: true }
const row = { id:runId, workspace_id:"ws", owner_id:"owner", status:"succeeded", output:"\n" + html,
  payload:{ tinker:{ version:1, chief:"chief", parentRunId:null } } }

function harness() {
  const writes = []
  const reader = {
    from(table) {
      assert.equal(table, "task_runs")
      const query = {}
      return { select() { return this }, eq(k,v) { query[k]=v; return this },
        maybeSingle() { return { data:Object.entries(query).every(([k,v]) => row[k]===v) ? row : null } } }
    },
  }
  const adminClient = () => ({
    from(table) {
      assert.equal(table, "tinker_preview_checks")
      return { upsert(data, options) {
        assert.equal(options.onConflict, "workspace_id,owner_id,run_id,output_hash")
        writes.push({...data})
        return {error:null}
      } }
    },
  })
  const tinkerAccess = async (req, requiresThread) => {
    assert.equal(requiresThread, true)
    if(req.denied) return new Response(null,{status:403})
    return {body:req.body,ctx:{supabase:reader,workspaceId:req.workspaceId,userId:req.userId}}
  }
  const exports = {}
  const {outputText} = ts.transpileModule(read("preview-check/route.ts"), {
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  })
  runInNewContext(outputText, { exports, Response, require:()=>({isUuid,documentFrom,readRef,createHash,adminClient,tinkerAccess}) })
  const send = async (fields={},scope={}) => (await exports.POST({
    workspaceId:"ws", userId:"owner", ...scope, body:{...body,...fields},
  })).status
  return {send,writes}
}

test("records only a boolean against the stored output fingerprint, including failed checks", async () => {
  const {send,writes}=harness()
  for (const passed of [false,true]) {
    assert.equal(await send({passed}),204)
    const {checked_at,...values}=writes.at(-1)
    assert.ok(Number.isFinite(Date.parse(checked_at)))
    assert.deepEqual(values,{workspace_id:"ws",owner_id:"owner",run_id:runId,output_hash:hash(row.output),passed})
  }
})

test("rejects invalid checks and stale, foreign or unauthorized revisions", async () => {
  const {send,writes}=harness()
  assert.equal(await send({passed:"true"}),400)
  assert.equal(await send({runId:[runId]}),400)
  assert.equal(await send({message:"browser error"}),400)
  assert.equal(await send({htmlHash:hash("old")}),409)
  assert.equal(await send({}, {workspaceId:"other"}),404)
  assert.equal(await send({}, {userId:"other"}),404)
  assert.equal(await send({}, {denied:true}),403)
  assert.equal(writes.length,0)
})

const canvas = read("canvas.html")
const section = (a,b) => canvas.slice(canvas.indexOf(a),canvas.indexOf(b,canvas.indexOf(a)))
const opening = section("async function openRun(", "async function recentRuns(")
const reporting = section("async function htmlDigest(", "function checkHTML(")

test("the canvas retries failed persistence without rechecking or leaking HTML", async () => {
  const attempts = []
  const context = {
    crypto, TextEncoder, URLSearchParams, canvasScope:body.scope, location:{search:"?thread=thread"},
    fetch:async (url,opts) => {
      assert.equal(url,"/tinker/preview-check")
      assert.equal(opts.keepalive,true)
      attempts.push(JSON.parse(opts.body))
      return {status:attempts.length===1?503:204}
    },
  }
  const report=runInNewContext(reporting+"\nreportPreview",context)
  await report({runId,html},false)
  assert.deepEqual(attempts,[{...body,passed:false},{...body,passed:false}])
})

test("existing cards do not manufacture passes and a failed check prevents opening", async () => {
  const reports=[]
  const board={items:[]}
  const revision={runId,html}
  const ctx={board,runRequest:async()=>revision,versioned:(_,d)=>d,AbortController,
    selected:new Set(),refreshPick(){},center(){},showResult:d=>board.items.push(d),
    reportPreview:async (_,pass)=>reports.push(pass),checkHTML:async()=>{throw Error("Broken")}}
  const open=runInNewContext(opening+"\nopenRun",ctx)
  await assert.rejects(open(runId),/couldn’t start/)
  assert.equal(board.items.length,0)
  ctx.checkHTML=async()=>{}
  await open(runId)
  await open(runId)
  assert.deepEqual(reports,[false,true])
})

test("real sandbox smoke probe separates working and inert buttons", {skip:!process.env.CHROME_BIN}, async t=>{
  const {default:puppeteer}=await import("puppeteer-core")
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  await page.setContent("<body></body>")
  await page.addScriptTag({content:[
    'const embedded=false,uid=()=>crypto.getRandomValues(new Uint32Array(2)).join("-"),scene=a=>a.html',
    section("function isTracker(", "function card("),
    section("async function htmlDigest(", "async function submitChief("),
  ].join("\n")})
  const check=(source,labels=[],advisory=false)=>page.evaluate(async (doc,labels,advisory)=>{
    try {const notes=await window.checkHTML({html:doc},new AbortController().signal,labels); return advisory?notes:true}
    catch(e){return e.message}
  },source,labels,advisory)
  assert.equal(await check(html),true)
  assert.match(await check(html.replace("this.textContent=2","void 0")),/no visible feedback/)
  const advisory=source=>check(source,[],true)
  const head=heading=>html.replace("<body>","<body>"+heading)
  assert.deepEqual(await advisory(html),[])
  assert.deepEqual(await advisory(head('<h1>[Your headline here]</h1>')),["placeholder"])
  assert.deepEqual(await advisory(head('<h2>Lorem ipsum dolor sit amet, example</h2>')),["placeholder"])
  assert.deepEqual(await advisory(head('<h1>[Your <span>headline</span> here]</h1>')),["placeholder"])
  assert.deepEqual(await advisory(head('<h1><span style="display:none">[Your headline here]</span>Portside</h1>')),[])
  const headline=style=>head('<h1 style="width:100px;font:24px/30px sans-serif;white-space:nowrap;'+style+'">Pack light. Stay late.</h1>')
  assert.deepEqual(await advisory(headline("overflow:hidden")),["clipped"])
  assert.deepEqual(await advisory(headline("overflow:clip")),["clipped"])
  assert.deepEqual(await advisory(headline("white-space:normal;overflow:hidden;height:32px")),["clipped"])
  for (const style of [
    "overflow:auto", "overflow:visible", "overflow:hidden;text-overflow:ellipsis",
    "overflow:hidden;white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1",
    "overflow:hidden;width:400px", "overflow:hidden;position:absolute;top:900px",
    "overflow:hidden;transform:scale(.8)", "overflow:hidden;white-space:normal;line-height:22px",
  ]) assert.deepEqual(await advisory(headline(style)),[],style)
  assert.deepEqual(await advisory(head('<h1 style="height:24px;overflow:hidden">Pier</h1>')),[])

  assert.deepEqual(await advisory(head('<h1 style="display:none">[Your headline here]</h1>')),[])
  assert.deepEqual(await advisory(head('<p>[Your headline here]</p><h1>Real project title</h1>')),[])
  assert.deepEqual(await advisory(head('<h1 style="background:white;color:#eee">Secret draft title</h1>')),["contrast"])
  assert.deepEqual(await advisory(head('<h1 style="background:linear-gradient(black,white);color:#eee">Draft title</h1>')),[])
  assert.deepEqual(await advisory(head('<h1 style="background:white;color:#123">Draft title</h1>')),[])
  assert.deepEqual(await advisory(head('<h1 style="color:#eee">Unknown backing</h1>')),[])
  assert.deepEqual(await advisory(head('<h1 style="background:white;color:#eee">[Your headline here]</h1>')),["placeholder","contrast"])
  assert.deepEqual(await advisory(html.replace('data-smoke','data-smoke style="color:white;background:#eee"')),["contrast"])
  const untrusted=html.replace("let x=0","Set.prototype[Symbol.iterator]=function*(){yield 'private text';yield {raw:'not a code'};yield 'placeholder';yield 'placeholder'}")
  assert.deepEqual(await advisory(untrusted),["placeholder"])
  // Each of these buttons would still react to a programmatic click.
  const css=style=>html.replace("data-smoke",'data-smoke style="'+style+'"')
  for(const source of [
    css("position:fixed;right:-10px;width:120px"),
    css("pointer-events:none"),
    html.replace("<body>",'<body><div style="position:fixed;inset:0;z-index:2;background:white"></div>'),
    html.replace("<body>",'<body><div style="width:14px;overflow:hidden">').replace("</button>","</button></div>"),
  ])assert.match(await check(source),/clipped or covered/)
  // Required labels can be disabled, but cannot be hidden inside a crop.
  const label=html.replace("<body>",'<body><div style="height:20px;overflow:clip"><button disabled style="margin-top:30px">Reset</button></div>')
  assert.match(await check(label,["reset"]),/Always show the button reset/)
  assert.equal(await check(label.replace("30px","0px").replace("20px","40px"),["reset"]),true)
  // A child icon may be the hit target. A fold or local scroll area isn't clipping.
  assert.equal(await check(html.replace(">1</button>",'><svg width="32" height="32" aria-label="Play"><circle cx="16" cy="16" r="14"/></svg></button>')),true)
  assert.equal(await check(css("margin-top:425px")),true)
  assert.equal(await check(css("position:fixed;bottom:10px;right:10px")
    .replace("<body>",'<body><div style="height:10px;overflow:hidden">').replace("</button>","</button></div>")),true)
  const local=html.replace("<body>",'<body><div style="width:240px;overflow:auto"><div style="padding-left:350px;width:500px">')
    .replace("</button>","</button></div></div>")
  assert.equal(await check(local),true)
})

test("sandbox exercises just one example, returning only an advisory status", {skip:!process.env.CHROME_BIN},async t=>{
  const {default:puppeteer}=await import("puppeteer-core")
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  await page.setContent("<body></body>")
  await page.addScriptTag({content:[
    'const embedded=false,uid=()=>crypto.getRandomValues(new Uint32Array(2)).join("-"),scene=a=>a.html',
    section("function isTracker(", "function card("),
    section("async function htmlDigest(", "async function submitChief("),
  ].join("\n")})
  const check=source=>page.evaluate(async doc=>{
    const messages=[]
    const receive=e=>messages.push(e.data)
    window.addEventListener("message",receive)
    try{
      const notes=await window.checkHTML({html:doc},new AbortController().signal)
      return {status:notes.interaction,notes:[...notes],messages,frames:document.querySelectorAll("iframe").length}
    }finally{window.removeEventListener("message",receive)}
  },source)
  const calc='<input type="number" value="35" data-try="28" oninput="this.dataset.edited=1" onchange="if(this.dataset.edited)document.querySelector(\'output\').value=\'$\' + (24*this.value-540)"><output data-expect="$132">$300</output>'
  const pass=await check(calc)
  assert.equal(pass.status,"passed")
  assert.equal(pass.frames,0)
  assert.deepEqual(pass.notes,[])
  assert.deepEqual(pass.messages,["declared","passed"].map((interaction,i)=>({
    interaction,tag:pass.messages[i].tag,issue:"",designNotes:[],
  })))
  const button='<input value="blue" data-try="orchid"><output data-expect="Now orchid">Now blue</output>'+
    '<button data-smoke onclick="document.querySelector(\'output\').value=\'Now   \'+document.querySelector(\'input\').value;this.disabled=true">Try</button>'
  assert.equal((await check(button)).status,"passed")
  assert.equal((await check(button.replace('Now orchid','orchid'))).status,"failed")
  // A startup-working button must not lose the draft if the sample alone
  // breaks it. A button that was inert at startup must still block.
  assert.equal((await check(button.replace('value="blue"', 'value="blue" oninput="document.querySelector(\'button\').disabled=true"'))).status,"failed")
  await assert.rejects(check(button.replace('onclick="','onclick="if(document.querySelector(\'input\').value===\'blue\')return;')),/no visible feedback/)
  assert.equal((await check(html)).status,"missing")
  const range=calc.replace('number','range')
  assert.equal((await check('<div style="height:860px"></div>'+range)).status,"passed")
  for(const invalid of [
    calc.replace('$132','$13'),calc.replace('$300','$132'),calc.replace('35','28'),
    calc.replace('onchange','data-inert'),calc.replace('data-expect','data-unknown'),
    calc.replace('number','password'),calc.replace('data-try','readonly data-try'),
    calc.replace('data-try','disabled data-try'),calc.replace('data-try','min="30" data-try'),
    calc.replace('data-try','style="pointer-events:none" data-try'),
    calc.replace('data-expect','style="color:transparent" data-expect'),
    calc.replace('data-expect','style="display:none" data-expect'),
    calc.replace('data-expect','style="display:block;width:8px;overflow:hidden" data-expect'),
    calc.replace('data-expect','style="position:absolute;left:1000px" data-expect'),
    calc+'<input data-try="5">',calc+'<output data-expect="private"></output>',
    calc.replace('28','0'.repeat(81)+'28'),calc.replace('28','28&#10;'),
    '<div style="opacity:0">'+calc+'</div>',calc+'<div style="position:fixed;inset:0;background:white"></div>',
  ]) assert.equal((await check(invalid)).status,"failed",invalid)
})

test("instant previews count only after an identical saved commit", async () => {
  const reports=[]
  const ctx = {
    building:false, controller:null, dockTurn:{fresh:true}, embedded:true, queuedBuilds:100, canvasSynced:true, revoked:false,
    $:selector=>({value:selector==="#ask"?"Build a CRM":"auto"}), AbortController,
    statusLine(){}, refreshPick(){}, notifyDock(){}, checkHTML:async()=>{},
    runRequest:async action=>action==="prepare"?{available:true,html}:{runId,html:"different"},
    openRun:async()=>({name:"Tracker"}), reportPreview:async (revision,pass)=>reports.push([revision.runId,pass]),
  }
  const submit=runInNewContext(section("async function submitChief(", "function setupChief(")+"\nsubmitChief",ctx)
  const event={preventDefault(){}}
  await submit(event)
  assert.equal(reports.length,0)
  ctx.runRequest=async action=>action==="prepare"?{available:true,html}:{runId,html}
  await submit(event)
  assert.deepEqual(reports,[[runId,true]])
  ctx.checkHTML=async()=>{throw Error("Failed")}
  await submit(event)
  assert.equal(reports.length,1)
})


test("a direct Tinker submission waits for a synchronized and authorized canvas",async()=>{
  const attempts=[]
  const ctx={
    building:false, dockTurn:{fresh:true}, embedded:true, queuedBuilds:100,
    $:()=>({value:"Build a CRM"}), AbortController, notifyDock(){},
    statusLine(){}, refreshPick(){}, controller:null,
    runRequest:async action=>attempts.push(action),
  }
  const submit=runInNewContext(section("async function submitChief(", "function setupChief(")+"\nsubmitChief",ctx)
  for(const [canvasSynced,revoked] of [[false,false],[true,true]]){
    Object.assign(ctx,{canvasSynced,revoked})
    await submit({preventDefault(){}})
  }
  assert.deepEqual(attempts,[])
})

test("a mismatched run or edited parent never opens, confirms or queues a revision",async()=>{
  let revision={runId:"different",html}
  const actions=[]
  const ctx={
    uid:()=>runId,queuedBuilds:100,board:{items:[{runId,html}]},selected:new Set(),refreshPick(){},center(){},
    runRequest:async action=>{ actions.push(action);return action==='build'?{runId,agentKey:'builder'}:revision },
    confirm:()=>{actions.push("confirm");return true},
  }
  const open=runInNewContext(opening+"\nopenRun",ctx)
  const queue=runInNewContext(section("async function queueBuild(", "function pick(")+"\nqueueBuild",ctx)
  await assert.rejects(open(runId),/different revision/)
  for(const saved of [{runId:"different",html},{runId,html:html+"edited"}]){
    revision=saved
    await assert.rejects(queue("Revise",[{runId,html}]),/differs/)
  }
  assert.deepEqual(actions,["open","open","open"])
  revision={runId,html}
  await queue("Revise",[{runId,html}])
  assert.deepEqual(actions.slice(3),["open","confirm","build"])
})

test("automatic saved checks run once per exact authorized selection and resume after visibility changes",async()=>{
  const selectedCard={id:"card",kind:"html",runId,html}
  const otherCard={id:"other",kind:"html",runId:"other-run",html:"other source"}
  let selection=selectedCard
  let checks=0,opens=0,blocked
  const events=[]
  const ctx={embedded:true,canvasSynced:true,revoked:false,building:false,reading:()=>true,readingId:selectedCard.id,
    board:{items:[selectedCard,otherCard]},parts:()=>[selection],isTracker:()=>false,
    document:{hidden:true,body:{inert:false}},queueMicrotask,AbortController,setTimeout,clearTimeout,
    notifyDock:(event,data)=>events.push([event,data]),
    runRequest:async(_,q)=>{opens++;return {...q,html:selection.html}},
    checkHTML:async()=>{checks++;if(blocked)await blocked;return Object.defineProperty([],"interaction",{value:"passed"})},
  }
  const api=runInNewContext([
    section("let designCheck=null","function notifyDock("),
    section("function canCheckDesign(","function options(a,e)"),
    "({scheduleDesign,unpublishedDesign,rememberDesign,discardDesignCheck})",
  ].join("\n"),ctx)
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  api.scheduleDesign();await settle();assert.equal(checks,0)
  ctx.document.hidden=false;api.scheduleDesign();await settle()
  assert.equal(checks,1);assert.equal(opens,2)
  assert.equal(events[0][1].cardId,"card")
  assert.equal(events[0][1].interaction,"passed")
  api.scheduleDesign();api.scheduleDesign();await settle();assert.equal(checks,1)
  assert.equal(api.unpublishedDesign(),undefined)
  ctx.canvasSynced=false;api.discardDesignCheck();api.scheduleDesign();await settle()
  ctx.canvasSynced=true;api.scheduleDesign();await settle();assert.equal(checks,1)
  assert.equal(api.unpublishedDesign(),undefined)

  selection=otherCard;ctx.readingId=selection.id
  let release;blocked=new Promise(resolve=>{release=resolve})
  api.scheduleDesign();await settle();assert.equal(checks,2)
  ctx.document.hidden=true;api.discardDesignCheck()
  release();await settle();assert.equal(events.length,1)
  blocked=null;ctx.document.hidden=false
  api.scheduleDesign();await settle();assert.equal(checks,3)
  assert.equal(events.at(-1)[1].cardId,"other")
})
