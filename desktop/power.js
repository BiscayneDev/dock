"use strict"
;(()=>{
const view=$("#power"), router=DockRouting
let machine={}, inventory=[], accounts={}, origin={}, page, goal, choice, current, testing=false, scanning=false, running=false, note="", answer="", error="", handoffNotice="", ticket=0
const pulse='<span class="pulse" aria-hidden="true"><i></i><i></i><i></i></span>'
const pretty=name=>name.replace(/^llama([0-9.]+):(\d+)b/i,"Llama $1 · $2B").replace(/^qwen([0-9.]+):(\d+)b-instruct/i,"Qwen $1 · $2B Instruct")
const names={auto:"Automatic",local:"On this Mac",codex:"Codex",claude:"Claude Code",cloud:"Dock Cloud"}
const button=(id,title,cls="")=>`<button class="${cls}" data-power="${id}" ${(running||testing||scanning)&&!["close","stop"].includes(id)?"disabled":""}>${title}</button>`
const options=(items,value)=>items.map(([id,title])=>`<option value="${esc(id)}" ${value===id?"selected":""}>${esc(title)}</option>`).join("")
const ranked=()=>router.rank(inventory,machine.memory||0,state.power?.checks)
const best=()=>ranked().find(m=>m.fits&&m.test?.quality>0)||router.rank(inventory,machine.memory||0).find(m=>m.fits)
function providers(){
  return ["codex","claude"].map(id=>{
    const status=accounts[id], ok=status==="account"
    const label=({account:id==="codex"?"Signed in with ChatGPT":"Signed in with Claude",other:"Connected · Check provider billing",missing:"Not installed",signin:"Sign in directly with the provider",unknown:"Couldn’t verify sign-in"})[status]||"Checking sign-in…"
    return `<div class="provider"><span class="mark ${id}">${id==="claude"?"✳":"›_"}</span><div><b>${names[id]}</b><small>${esc(label)}</small></div>${button("tool-"+id,status==="missing"?"Get app":ok||status==="other"?"Open ↗":"Connect","outline")}</div>`
  }).join("")
}
function frame(content){
  view.innerHTML=`<div class="deck"><section class="picture"><div class="brand"><img src="sail.svg" alt="">Dock</div>
   <div class="caption"><div class="powerLabel"><i></i> ${scanning?"Checking your Mac":"Your workspace"}</div>
   <h1>${page==="setup"?"Power your<br><em>crew.</em>":"Where work<br><em>begins.</em>"}</h1>
   <p>${page==="setup"?"Give your crew the tools you already have. Choose what stays on your Mac.":"Tell Dock what you need. See who will work on it before anything starts."}</p>
   <div class="spec">${[machine.chip,machine.memory&&machine.memory+" GB memory",machine.disk&&machine.disk+" GB free"].filter(Boolean).map(x=>"<span>"+esc(x)+"</span>").join("")}</div></div></section>
   <section class="controls"><nav>${button("setup","Setup",page==="setup"?"on":"")}${button("work","Start work",page==="work"?"on":"")}<span></span>${button("close",icon("x",20)+"<span class='sr'>Close crew setup</span>")}</nav>
   <main>${content}<div id="powerError" role="alert">${esc(error)}</div><p id="powerHandoff" role="status">${esc(handoffNotice)}</p></main></section></div>`
}
function setup(){
  const rec=best(), selected=ranked().find(x=>x.name===current)
  const heading=scanning?"Looking for local models…":rec?pretty(rec.name):"Set up local AI"
  const fit=rec?.test?`Scored ${rec.test.quality}/3 on a sample review in ${rec.test.seconds.toFixed(1)}s.`:rec?"Fits the memory estimate. Test with a short sample to check performance.":""
  frame(`<div class="powerHead"><h2>On your Mac</h2>${button("scan",icon("refresh-cw",14)+" Refresh")}</div>
   <div class="recommend"><div class="powerLabel">${icon("laptop",15)} ${rec?.test?"Best tested fit":rec?"Suggested fit":"Local inference"}</div>
   <h3>${esc(heading)}</h3><p>${testing?pulse+esc(note):esc(note||fit||(scanning?"Checking available memory and installed apps…":inventory.length?"No tested model fits comfortably. Try a smaller chat model.":"Start Ollama to find models on this Mac."))}</p>
   ${inventory.length?`<div class="row"><select id="powerModel" aria-label="Local model" ${testing||scanning?"disabled":""}>${ranked().map(m=>`<option ${m.fits?"":"disabled"} ${m.name===current?"selected":""} value="${esc(m.name)}">${esc(pretty(m.name))} · ${(m.bytes/1e9).toFixed(1)} GB${m.fits?"":" · Too large"}</option>`).join("")}</select>${testing?button("stop","Stop"):button("test",rec?.test?"Retest":"Test models","outline")}</div>`:
     scanning?"":button("ollama","Open Ollama","outline")+button("download","Get Ollama ↗")}
   ${ranked().some(m=>m.test)&&!testing?`<details><summary>Compare results</summary>${ranked().map(m=>`<small>${esc(pretty(m.name))} · ${m.test?.quality?m.test.quality+"/3 · "+m.test.seconds.toFixed(1)+"s":m.test?esc(m.test.issue||"Check incomplete"):"Not tested"}</small>`).join("")}</details>`:""}</div>
   <h2>Coding tools</h2>${providers()}
   <p>Each tool uses its own sign-in and limits. Dock never needs your password.</p>
   <div class="powerFoot">${button("use","Use "+esc(selected?.fits?pretty(selected.name):"automatic routing")+icon("arrow-right"),"continue")}</div>`)
}
function work(){
  frame(`<div class="powerHead"><h2>What needs doing?</h2></div>
    ${origin.project?`<p class="project">${icon("folder-open",15)} ${esc(origin.project)}</p>`:""}
    <textarea id="powerGoal" aria-label="Task for your crew" maxlength="2000" placeholder="Summarize a note, review code or build a feature…"${running?" disabled":""}>${esc(goal)}</textarea>
    <div class="powerHead"><label for="powerMode">Route with</label><select id="powerMode" ${running?"disabled":""}>${options(Object.entries(names),choice)}</select></div>
    <div id="prediction" aria-live="polite"></div>
    ${answer?`<article><b>Local response</b><p>${esc(answer)}</p>${button("export","Save response","outline")}</article>`:""}`)
  predict()
}
function predict(){
  const r=router.route(goal,choice,accounts,current), id=r.id
  const local=id==="local", cloud=id==="cloud", missing=!local&&!cloud&&accounts[id]!=="account"
  const info=local?(current?"Only your task text goes to "+pretty(current)+". No file access or cloud calls.":"Choose a local model in Setup."):
    cloud?"Hosted work uses Dock credits. Review and approve a brief in your workspace. No schedule is created here.":
    missing?"Check your connection in Setup. No automatic fallback.":"Select a project folder next. The tool receives your request and can read that folder. It starts in " + (id==="codex"?"read-only":"planning") + " mode. Your provider’s limits apply."
  const label=local?current?"Run locally":"Open setup":cloud?"Review in Dock":missing?"Open setup":"Continue with "+names[id]
  $("#prediction").innerHTML=`<div class="recommend"><div class="powerLabel">${icon("compass",15)} ${choice==="auto"?"Automatic routing":"Selected route"}</div><h3>${names[id]}</h3><p>${esc(r.reason)} ${esc(info)}</p></div>
    ${running?'<div class="waiting">'+pulse+' Working on your Mac'+button("stop","Stop","outline")+'</div>':button("go",label+icon("arrow-right"),"continue")}`
  const go=view.querySelector('[data-power="go"]')
  if(go)go.disabled=!goal.trim()||scanning
}
function draw(){if(view.open)(page==="work"?work:setup)()}
async function scan(){
  const epoch=++ticket
  note=error=""; scanning=true
  machine=await native("machine")
  draw()
  const result=await Promise.all([native("inventory").catch(()=>[]),...["codex","claude"].map(tool=>native("provider",{tool}).catch(()=>"unknown"))])
  if(epoch!==ticket)return
  inventory=result[0];models=inventory.map(m=>m.name)
  accounts={codex:result[1],claude:result[2]}
  current=ranked().find(m=>m.name===state.power?.model&&m.fits)?.name||best()?.name||""
  scanning=false;draw()
}
async function test(){
  if(busy)throw Error("Finish the current crew run first.")
  const candidates=ranked().filter(m=>m.fits).slice(0,4)
  if(!candidates.length)throw Error("No installed model fits the memory estimate.")
  const epoch=++ticket, results={}
  testing=true
  try{
    for(const m of candidates){
      note="Testing "+m.name+" · "+(candidates.indexOf(m)+1)+" of "+candidates.length
      draw()
      const start=performance.now()
      let issue=""
      const text=await native("generate",{model:m.name,benchmark:true,prompt:"Which task must be fixed first? A: typo in footer. B: users cannot log in. Answer with the letter and a short reason mentioning the specific issue, under eight words."}).catch(e=>{issue=e.message;return ""})
      if(epoch!==ticket)return
      results[m.digest||m.name]={quality:router.grade(text),seconds:(performance.now()-start)/1000,issue}
    }
    state.power={...state.power,checks:results}
    current=best()?.name||""
    if(!Object.values(results).some(r=>r.quality))error="The sample didn’t finish successfully. This suggestion is based on memory only. See Compare results for details."
    await save()
  }finally{testing=false;note="";draw()}
}
function close(){
  if(testing||running){++ticket;native("cancel")}
  view.close()
  native("closePower")
}
window.dismissPower=close
window.openPower=async(input={})=>{
  if(view.open)return
  origin=input;goal=input.goal||"";choice="auto";page=goal?"work":"setup";answer=note=error=handoffNotice=""
  view.showModal()
  await scan()
}
view.oncancel=e=>{e.preventDefault();close()}
view.oninput=e=>{
  if(e.target.id==="powerGoal"){goal=e.target.value;answer="";view.querySelector("article")?.remove();predict()}
}
view.onchange=e=>{
  if(e.target.id==="powerMode"){choice=e.target.value;predict()}
  if(e.target.id==="powerModel"){current=e.target.value;setup()}
}
view.onclick=async e=>{
  const a=e.target.closest("[data-power]")?.dataset.power
  if(!a)return
  error=handoffNotice=""
  try{
    if(a==="close")return close()
    if(a==="stop"){++ticket;await native("cancel");return}
    if(a==="scan")return await scan()
    if(a==="test")return await test()
    if(a==="ollama"||a==="download"){await native(a==="ollama"?"openOllama":"downloadOllama");return}
    if(a.startsWith("tool-")){
      const tool=a.slice(5)
      const receipt=await native("launchTool",{tool,goal:""})
      handoffNotice=router.handoffMessage(tool,receipt);draw();return
    }
    if(a==="setup"||a==="work"){page=a;draw();return}
    if(a==="use"){
      state.power={...state.power,model:current}
      if(current){state.model=current;if($("#currentModel"))$("#currentModel").textContent=current;if($("#models"))modelPicker()}
      await save();page="work";draw();$("#powerGoal").focus();return
    }
    if(a==="export"){await native("export",{data:goal+"\n\n"+answer});return}
    if(a!=="go"||!goal.trim()||running)return
    const {id}=router.route(goal,choice,accounts,current)
    if(id==="cloud"){
      if(goal.length>280)throw Error("Dock Cloud accepts up to 280 characters.")
      const submit=view.querySelector('[data-power="go"]')
      submit.disabled=true
      try{
        await native("cloudDraft",{goal:origin.project?origin.project+" — "+goal:goal,projectId:origin.projectId||""})
        view.close()
      }finally{submit.disabled=false}
    }else if(id==="local"&&current){
      if(busy)throw Error("Wait for the local crew to finish.")
      running=true;answer="";draw()
      try{answer=await native("generate",{model:current,prompt:goal})}
      finally{running=false;draw()}
    }else if(accounts[id]==="account"){
      const receipt=await native("launchTool",{tool:id,goal:origin.project?"Project: "+origin.project+"\n"+goal:goal})
      handoffNotice=router.handoffMessage(id,receipt);draw()
    }else{page="setup";draw()}
  }catch(err){error=err.message||"Try again.";if($("#powerError"))$("#powerError").textContent=error}
}
})()
