import { trackerExamplesMeta, trackerMeta } from "./records.ts"

// Deliberately narrow. A revision, research request or unrelated pipeline needs the regular builder.
export function trackerDocument(prompt: string): string | null {
  const request = prompt.trim().replace(/\s+/g," ").replace(/^(?:hey[ ,]+)?chief[ ,]+/i, "")
  const verb = /^(?:(?:can|could|would) you |please )?(?:make|build|design|create|generate|spin up|put together|set up|give me|i (?:want|need))\b/i
  const nounShortcut = /^(?:(?:a|an|my|our|the|internal|new|simple|basic) )*(?:gtm|go[- ]to[- ]market) (?:initiative |campaign |launch )?(?:tracker|pipeline)\b/i
  if (!verb.test(request) && !nounShortcut.test(request)) return null
  const organization = /\b[Ff]or\s+([A-Z][A-Za-z0-9'-]*(?: (?:& )?[A-Z][A-Za-z0-9'-]*){0,3})(?=\s+to\b|[.!?,]?$)/.exec(request)
  const org = organization?.[1].slice(0, 50).replaceAll("&", "&amp;") ?? "Workspace"
  const brief = request.replace(verb,"").replace(organization?.[0] ?? "", "")
  const accelerator = /\baccelerators?\b/i.test(brief)
  const crm = /\bcrm\b/i.test(brief)
  // Keep this path deterministic. A bespoke dashboard, external integration,
  // existing data request or extra field must still reach the regular Builder.
  const gtm = /\b(?:gtm|go[- ]to[- ]market)\b/i.test(brief)
  const supported = /^(?:a|an|the|me|my|our|us|for|and|with|of|to|tap|into|different|various|simple|basic|new|interactive|responsive|business|startup|sales|outreach|deals?|leads?|customers?|prospects?|partnerships?|investors?|accelerators?|programs?|crm|pipelines?|track(?:er|ing)?|manage|contacts?|companies|notes|stages?|dates?|due|next|steps?|search|filters?|please)$/i
  if (gtm) {
    const normalized = brief.replace(/\bgo[- ]to[- ]market\b/i, "gtm")
    if (!/\bgtm (?:initiative |launch |campaign )?(?:tracker|pipeline)\b/i.test(normalized)) return null
    const allowed = /^(?:a|an|me|us|my|our|the|new|internal|simple|basic|gtm|tracker|pipeline|with|and|next|steps?|due|dates?|notes|owners?|channels?|goals?|stages?|search|initiatives?|launch|campaign|please)$/i
    if (normalized.split(/[\s,.!?]+/).some(word => word && !allowed.test(word))) return null
  } else {
    if (!crm && !/\bpipelines?\b/i.test(brief) && !(accelerator && /\btrack(?:er|ing)?\b/i.test(brief))) return null
    if (brief.split(/[\s,.!?]+/).some(word => word && !supported.test(word))) return null
  }
  const subject = gtm ? "initiative" : accelerator ? "program" : "company"
  const title = gtm ? "GTM tracker" : accelerator ? "Accelerator pipeline" : /\binvestors?\b/i.test(request) ? "Investor pipeline"
    : /\bpartnerships?\b/i.test(request) ? "Partnership pipeline" : crm ? "Contact pipeline" : "Sales pipeline"
  const stages = gtm ? ["Planned", "In progress", "Live", "Done", "Paused"]
    : accelerator ? ["Research", "Shortlist", "Applying", "Submitted", "Interview", "Accepted", "Passed"]
    : ["Prospect", "Contacted", "Meeting", "Proposal", "Won", "Lost"]
  const samples = gtm ? [
    ["Design partners", 1, "Maya", "Invite five founders", null, "", "Outreach", "3 pilots"],
    ["Launch demo", 0, "Eli", "Record the walkthrough", null, "", "Social", "20 signups"],
    ["Referral pilot", 2, "Sam", "Review first cohort", null, "", "Partners", "5 introductions"],
  ] : accelerator ? [
    ["Y Combinator", 0, "", "Check batch dates and application requirements", null, "https://www.ycombinator.com/apply"],
    ["Techstars", 0, "", "Shortlist programs by industry and location", null, "https://www.techstars.com/accelerators"],
    ["Alchemist Accelerator", 0, "", "Review enterprise focus and founder fit", null, "https://www.alchemist.vc/"],
  ] : [
    ["Juniper Labs", 2, "Maya Chen", "Send meeting agenda", null],
    ["Folio Studio", 3, "Eli Park", "Follow up on proposal", null],
    ["Atlas Works", 1, "Sam Bell", "Schedule a call", null],
    ["Pine & Co", 0, "", "Identify decision maker", null],
  ]

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${trackerMeta}${trackerExamplesMeta}<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${org} · ${title}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#fcfbf7;color:#182f2c;font:14px/1.45 Geist,system-ui,sans-serif;--line:#d8ded7;--muted:#52645f;--accent:#075747}
main{max-width:1080px;margin:auto;padding:clamp(14px,3.7vw,44px)}
header,footer,nav,.flex{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
header{display:grid;grid-template-columns:minmax(0,1fr) auto}
.brand{color:var(--accent);font-weight:650;font-size:11px;letter-spacing:.11em;text-transform:uppercase;margin-bottom:6px}
.brand,h1,h2,#detail{overflow-wrap:anywhere}
h1,h2{margin:0;font-weight:620;line-height:1.12;letter-spacing:-.04em}h1{font-size:clamp(24px,4.7vw,38px)}h2{font-size:22px}
button,input,select,textarea{font:inherit;color:inherit;min-width:0;border:1px solid #becbc2;background:#fff;border-radius:7px;padding:8px 10px;min-height:38px}
button,select{cursor:pointer}button{font-weight:580}button:hover,select:hover{background:#edf2ed}
.primary{background:var(--accent);color:#fff;border-color:transparent;padding-inline:14px}.primary:hover{background:#073f35}
button:focus-visible,select:focus-visible,input:focus,textarea:focus{outline:2px solid #157563;outline-offset:2px}
::placeholder{color:#64746f;opacity:1}
.sub,footer{font-size:12px;color:var(--muted)}.sub{display:block;margin-top:3px}
nav{margin:clamp(12px,3vw,26px) 0 14px;border-bottom:1px solid var(--line);gap:0 clamp(10px,3vw,30px);justify-content:flex-start}
nav[hidden]+.tools{margin-top:22px}
nav button{display:flex;align-items:baseline;padding:9px 0;gap:6px;font-size:13px;color:var(--muted);background:transparent;border:none;border-bottom:2px solid transparent;border-radius:0}
nav button[aria-pressed=true],nav button:hover{color:var(--accent);border-color:currentColor;background:none}
nav b{font-variant-numeric:tabular-nums;font-size:12px;font-weight:500}
.tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;font-size:13px}
.tools input{flex:1 1 158px}.tools select{flex:0 1 auto}
#list{border-block:1px solid #a9bbb0}
.row{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1.2fr) 114px 42px;align-items:start;gap:clamp(10px,2vw,22px);padding:16px 0;overflow-wrap:anywhere}
.row+.row{border-top:1px solid var(--line)}
.row:hover:not(.head){background:#f5f6f0}
.head{padding:9px 0;font-size:12px;font-weight:550;color:var(--muted)}
.row strong{font-weight:650;font-size:15px;letter-spacing:-.015em}
.row button,#clear{font-size:13px;color:var(--accent);min-height:32px;padding:4px;background:transparent;border:0}
.row button:hover,#clear:hover{text-decoration:underline;text-underline-offset:3px}
.row .step{text-align:left;font-size:14px;padding:0;color:inherit;font-weight:450;line-height:1.45}
.row .step:hover{text-decoration:none;color:var(--accent)}.step:hover .action{text-decoration:underline;text-underline-offset:3px}
.stage{position:relative;display:flex;align-items:center}
.stage:before{content:"";position:absolute;left:3px;width:7px;height:7px;border-radius:50%;background:var(--tone);pointer-events:none}
.stage select{background:transparent;border:none;font-size:13px;font-weight:530;min-height:32px;padding:2px 0 2px 13px;width:100%}
.stage select:hover{background:#e8eee7}
.row>.stage,.row>.edit{margin-top:-5px}
.samples{font-size:12px;color:var(--muted);font-weight:550;border-block:1px solid var(--line);padding:7px 0;background:#edf1ea;text-align:center}
.late,.danger{color:#a6392e}.due{color:#88520a;font-weight:600}
footer{margin-top:10px;gap:4px 12px}#clear{font-size:12px;margin-left:auto}#warning{margin:0}
dialog{background:#fff;border:1px solid var(--line);border-radius:12px;color:inherit;width:min(94%,490px);max-height:94dvh;padding:20px;box-shadow:0 14px 60px #142f2b25}
dialog::backdrop{background:#11231d55}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0}
label{display:grid;gap:4px;font-size:12px;font-weight:600;min-width:0}label>*{width:100%;font-size:14px;font-weight:400}.full{grid-column:1/-1}textarea{resize:vertical}
[hidden]{display:none!important}.empty{text-align:center;padding:24px}.empty p{margin:0}.empty button{margin-top:10px}
@media(max-width:640px){.row strong,.row .step{font-size:14px}.row{padding-block:12px}.head{padding-block:8px}}
@media(max-width:539px){
 .head{display:none}.row{grid-template-columns:minmax(0,1fr) 114px;gap:9px}.stage{grid-column:2;grid-row:1}
 .row>.edit{justify-self:end;margin-top:0}.step.has-step:before{content:"Next: ";color:var(--muted)}
 .tools input{flex-basis:100%}.tools select{flex:1 1 auto}
}
@media(max-width:420px){.fields{grid-template-columns:1fr}dialog{padding:14px}.tools{gap:6px}nav{justify-content:space-between;gap:0 6px}nav button{gap:4px;font-size:12px}header{display:flex}#add{padding-inline:9px;font-size:13px}}
@media(pointer:coarse){button,input,select,.row button,.stage select,#clear{min-height:44px}}
</style></head><body>
<main><header><div>${organization ? `<div class="brand">${org}</div>` : ""}<h1>${gtm ? "Go-to-market" : title}</h1></div>
<button class="primary" id="add" data-smoke>+ Add ${subject}</button></header>
<nav aria-label="Pipeline summary"></nav>
<div class="tools"><input type="search" id="search" aria-label="Search" placeholder="${gtm ? "Search initiatives" : "Search records"}">
<select id="filter" aria-label="Filter by stage"><option value="">All stages</option></select>
<select id="sort" aria-label="Sort by"><option value="due">Next due</option><option value="name">Name A–Z</option><option value="stage">Stage</option></select></div>
<div id="list"></div>
<footer><span id="count" role="status"></span><button id="clear">Remove examples</button></footer>
<p id="warning" class="sub">Preview only. Edits reset when you leave.</p>
</main>
<dialog id="editor" aria-labelledby="heading"><h2 id="heading"></h2>
<div class="fields">
<label class="full">${gtm ? "Initiative" : accelerator ? "Program" : "Company"} name<input id="name" maxlength="100" required></label>
<label>Stage<select id="stage"></select></label><label>Next due<input id="date" type="date" min="1000-01-01" max="9999-12-31"></label>
${gtm ? '<label>Owner<input id="owner" maxlength="80"></label><label>Channel<input id="channel" maxlength="80"></label><label class="full">Goal<input id="goal" maxlength="140" placeholder="e.g. Book 10 demos"></label>' : '<label class="full">Contact or email<input id="contact" maxlength="160"></label>'}
<label class="full">Next step<input id="step" maxlength="180"></label>
<label class="full">Notes<textarea id="notes" maxlength="1200" rows="2"></textarea></label>
</div><div class="flex"><button id="remove" class="danger">Delete</button><div class="flex"><button id="cancel">Cancel</button><button class="primary" id="save">Save ${subject}</button></div></div></dialog>
<dialog id="confirm" aria-labelledby="question"><h2 id="question"></h2><p id="detail"></p><div class="flex"><button id="back">Cancel</button><button class="primary" id="yes">Confirm</button></div></dialog>
<script>
const $=id=>document.getElementById(id), stages=${JSON.stringify(stages)}, samples=${JSON.stringify(samples)}
const gtm=${gtm}
const colors=gtm?['#8b958e','#b37720','#13755c','#4a7088','#9c5b49']:['#8b958e','#4a7088','#b37720','#805577','#13755c','#4a7088','#9c5b49']
const day=n=>{const d=new Date();d.setDate(d.getDate()+n);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
const textFields=['name',...(gtm?['owner','channel','goal']:['contact']),'step','notes']
const fields=[...textFields,'stage','date']
let rows=samples.map(([name,stage,contact,step,n,url,channel,goal])=>({name,stage,...(gtm?{owner:contact,channel,goal}:{contact}),step,date:n==null?'':day(n),notes:url||'',example:!url}))
let editing=null, scope=0
const optionList=el=>stages.forEach((s,i)=>el.add(new Option(s,i)))
optionList($('stage'));optionList($('filter'))
const element=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el}
function reset(){scope=0;$('search').value='';$('filter').value='';render()}
function render(){
 const active=r=>r.stage<stages.length-2, soon=r=>active(r)&&r.date&&r.date<=day(7)
 const groups=[['All',()=>true],['Active',active],['Due by '+new Date(day(7)+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}),soon],[stages.at(-2),r=>r.stage===stages.length-2]]
 const real=rows.filter(r=>!r.example)
 const nav=document.querySelector('nav');nav.replaceChildren();nav.hidden=!real.length
 groups.forEach(([label,match],i)=>{const b=element('button',label);b.append(element('b',real.filter(match).length));b.setAttribute('aria-pressed',String(scope===i));b.onclick=()=>{scope=i;$('filter').value='';render();nav.children[i].focus()};nav.append(b)})
 const term=$('search').value.trim().toLowerCase(), filter=$('filter').value
 const visible=rows.filter(r=>(!scope||!r.example)&&groups[scope][1](r)&&(filter===''||r.stage===Number(filter))&&textFields.some(k=>r[k].toLowerCase().includes(term)))
 const sort=$('sort').value
 visible.sort((a,b)=>Number(a.example)-Number(b.example)||(sort==='name'?a.name.localeCompare(b.name):sort==='stage'?a.stage-b.stage:(active(a)&&a.date||'z').localeCompare(active(b)&&b.date||'z')))
 const list=$('list');list.replaceChildren()
 $('count').textContent=real.length?visible.filter(r=>!r.example).length+' of '+real.length+' shown':''
 $('clear').hidden=!rows.some(r=>r.example)
 if(!visible.length){const empty=element('div',undefined,'empty');empty.append(element('p',rows.length?'No matching records.':'${gtm ? 'Add an initiative to start tracking your launch.' : 'Add a '+subject+' to start your pipeline.'}'));if(rows.length){const b=element('button','Clear filters');b.onclick=reset;empty.append(b)}list.append(empty);return}
 const head=element('div',undefined,'row head')
 for(const label of ['${gtm ? "Initiative / owner" : accelerator ? "Program / contact" : "Company / contact"}','Next step','Stage',''])head.append(element('span',label))
 list.append(head)
 const firstExample=visible.find(r=>r.example)
 visible.forEach(r=>{
   if(r===firstExample)list.append(element('div',gtm?'Examples · Edit one to make it yours':'Example companies','samples'))
   const row=element('div',undefined,r.example?'row example':'row'), name=element('div'), next=element('button',undefined,r.step?'step has-step':'step')
   if(r.example){row.setAttribute('role','group');row.setAttribute('aria-label','Example: '+r.name)}
   next.onclick=()=>openEditor(r,'step')
   next.append(element('span',r.step||'Add next step','action'))
   name.append(element('strong',r.name))
   if(gtm){
     name.append(element('span',[r.owner||'Unassigned',r.channel].filter(Boolean).join(' · '),'sub'))
     if(r.goal)name.append(element('span','Goal: '+r.goal,'sub'))
   }else name.append(element('span',r.contact||(r.notes.startsWith('https://')?'Source in notes':'No contact'),'sub'))
   const stage=element('select');stage.setAttribute('aria-label','Stage for '+r.name);optionList(stage);stage.value=r.stage;const status=element('div',undefined,'stage')
   status.style.setProperty('--tone',colors[r.stage]);status.append(stage)
   stage.onchange=()=>{r.stage=Number(stage.value);persist();render()}
   const overdue=active(r)&&r.date&&r.date<day(0)
   const date=r.date?new Date(r.date+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):'No due date'
   const when=r.example||!active(r)||!r.date?date:overdue?'Overdue · '+date:r.date===day(0)?'Due today':r.date===day(1)?'Due tomorrow':'Due '+date
   if(!r.example||r.date){
     const due=element('span',when,'sub '+(r.example?'':overdue?'late':soon(r)?'due':''))
     due.title=date;next.append(due)
   }
   next.setAttribute('aria-label','Edit next step for '+r.name+': '+(r.step||'No next step')+(r.example&&!r.date?'':', '+when))
   const edit=element('button','Edit','edit');edit.setAttribute('aria-label','Edit '+r.name);edit.onclick=()=>openEditor(r)
   row.append(name,next,status,edit);list.append(row)
 })
}
function openEditor(row,focus='name'){
 editing=row;$('heading').textContent=(row?'Edit':'Add')+' ${subject}'+(row?.example?' · Example':'')
 if(gtm)$('save').textContent=row?.example?'Save as my initiative':'Save initiative'
 fields.forEach(k=>$(k).value=row?.[k]??(k==='stage'?0:''))
 $('name').setCustomValidity('');$('remove').hidden=!row;$('editor').showModal();$(focus).focus()
}
$('filter').onchange=()=>{scope=0;render()}
$('search').oninput=render
$('sort').onchange=render
$('add').onclick=()=>openEditor(null)
$('cancel').onclick=()=>$('editor').close()
$('name').oninput=()=>$('name').setCustomValidity('')
$('save').onclick=()=>{
 if(!$('name').value.trim())$('name').setCustomValidity('Enter a name.')
 if(!$('name').reportValidity()||!$('date').reportValidity())return
 const record=Object.fromEntries(fields.map(k=>[k,$(k).value.trim()]));record.stage=Number(record.stage)
 if(editing)Object.assign(editing,record,gtm?{example:false}:{})
 else rows.unshift({...record,example:false})
 $('editor').close();persist();reset()
}
function ask(question,detail,accept){
 $('question').textContent=question;$('detail').textContent=detail
 $('yes').onclick=()=>{$('confirm').close();accept();persist();reset()}
 $('confirm').showModal()
}
$('back').onclick=()=>$('confirm').close()
$('remove').onclick=()=>ask('Delete this ${subject}?',editing.name,()=>{rows=rows.filter(r=>r!==editing);$('editor').close()})
$('clear').onclick=()=>ask('Remove all examples?',gtm?'Initiatives you added or saved as your own will stay.':'This includes edited examples. Records you added will stay.',()=>{rows=rows.filter(r=>!r.example)})
let changed=false
function persist(){
 changed=true
 $('warning').textContent='Changes are only in this preview until saved.'
 if(parent!==window)parent.postMessage({action:'tracker-save',state:JSON.stringify(rows)},'*')
}
function validRow(r){
 if(!r||typeof r.example!=='boolean'||!Number.isInteger(r.stage)||!stages[r.stage])return false
 if(!textFields.every(k=>typeof r[k]==='string'&&r[k].length<=$(k).maxLength)||!r.name.trim())return false
 const date=document.createElement('input')
 date.type='date';date.value=r.date
 return typeof r.date==='string'&&r.date.length<=10&&date.value===r.date
}
window.addEventListener('message',event=>{
 if(event.source!==parent||parent===window)return
 const msg=event.data
 if(msg?.action==='tracker-connected'&&!changed)$('warning').textContent='Changes save to this canvas.'
 if(msg?.action==='tracker-saved'&&changed)$('warning').textContent='Saved on canvas.'
 if(msg?.action!=='tracker-load'||changed||typeof msg.state!=='string')return
 try{
   const saved=JSON.parse(msg.state)
   if(!Array.isArray(saved)||!saved.every(validRow))throw Error()
   rows=saved
   $('warning').textContent='Loaded from canvas.'
   reset()
 }catch{$('warning').textContent='Could not load saved records.'}
})
render()
</script></body></html>`
}
