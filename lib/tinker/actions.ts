import { trackerMeta } from "./records.ts"

export function actionRows(bullets: { role: string; takeaway: string }[]) {
  return bullets.map(({ role, takeaway }, index) => ({
    rank: index + 1,
    project: role,
    action: takeaway,
    owner: "Me",
    due: "",
    status: "Open",
    notes: "",
  }))
}

export const actionDocument = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8">${trackerMeta}<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Weekly actions</title>
<style>
*{box-sizing:border-box}body{background:#f6f5ef;color:#182f36;margin:0;font:14px/1.45 system-ui,sans-serif}
main{max-width:930px;margin:auto;padding:clamp(14px,3vw,30px)}
header,nav,.line,.pair,footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
h1{font:34px/1.12 Georgia,serif;margin:3px 0 8px;letter-spacing:-1px}small,footer{color:#51686a;font-size:12px}
label{font-size:12px;color:#34515a;display:grid;gap:3px;flex:1}
progress{width:100%;height:7px;accent-color:#177260;display:block;margin:6px 0 14px}
button,select,input,textarea{border-radius:8px;padding:8px 9px;background:white;border:1px solid #d4dcd9;font:inherit;color:inherit;min-width:0}
button,select{cursor:pointer}button:hover,summary:hover{background:#e0efe9}
button.primary{background:#145947;color:white;border-color:transparent}
:focus-visible{outline:2px solid #127889;outline-offset:2px}
textarea{width:100%;resize:vertical}nav{margin-bottom:12px}select{max-width:100%}
article{border:1px solid #dbe1dc;border-radius:13px;margin:8px 0;padding:13px;background:#fff}
b{overflow-wrap:anywhere}p{margin:7px 0;white-space:pre-wrap;overflow-wrap:anywhere}
summary{cursor:pointer;font-size:12px;font-weight:600;color:#1e685f;margin:6px 0}
.done p{text-decoration:line-through;color:#657572}.late{color:#943620}
.tag{font:11px ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase;color:#266859}
footer{margin-top:15px}.pair{align-items:end;margin:9px 0}.pair>*{min-width:120px}
</style></head><body><main>
<header><div><div class="tag">Dock / Weekly review</div><h1>Weekly actions</h1></div><strong id="total"></strong></header>
<progress id="bar" value="0" max="1"></progress>
<nav><select id="project" aria-label="Project"></select><select id="filter" aria-label="Show actions"><option>All actions</option><option>Open</option><option>In progress</option><option>Done</option><option>Due today</option></select><button id="add" class="primary" disabled>+ Action</button></nav>
<section id="rows"></section><footer><span role="status" id="sync">Loading from Dock…</span><button id="csv">Copy CSV</button></footer>
<textarea id="export" aria-label="CSV export" hidden readonly rows="5"></textarea>
</main><script>
const el=id=>document.getElementById(id), statusList=['Open','In progress','Done']
let rows=[],loaded=false
const node=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n}
function commit(next){
 const state=JSON.stringify(next)
 if(state.length>120000){el('sync').textContent='Tracker full. Shorten a note and retry.';return false}
 rows=next;el('sync').textContent='Saving to canvas…';parent.postMessage({action:'tracker-save',state},'*');el('export').hidden=true;return true
}
function draw(open=-1){
 const list=el('rows'),select=el('project'),prev=select.value,now=new Date(),today=new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,10)
 select.replaceChildren(new Option('All projects',''))
 for(const p of new Set(rows.map(r=>r.project)))select.add(new Option(p,p))
 select.value=rows.some(r=>r.project===prev)?prev:''
 list.replaceChildren()
 const done=rows.filter(r=>r.status==='Done').length
 el('total').textContent=done+' of '+rows.length+' done'
 el('bar').max=rows.length||1;el('bar').value=done
 rows.forEach((r,i)=>{
 const filter=el('filter').value
 if(i!==open&&((select.value&&select.value!==r.project)||(filter==='Due today'?r.due!==today||r.status==='Done':filter!=='All actions'&&r.status!==filter)))return
 const card=node('article',''),head=node('div',''),btn=node('button',r.status==='Done'?'Reopen':'Mark done')
 head.className='line';btn.setAttribute('aria-label',btn.textContent+' '+r.project)
 btn.onclick=()=>{if(commit(rows.map((v,j)=>j===i?{...v,status:r.status==='Done'?'Open':'Done'}:v)))draw()}
 head.append(node('b',String(r.rank).padStart(2,'0')+'   '+r.project),btn)
 const info=node('small',r.status+'  ·  '+r.owner+(r.due?'  ·  Due '+r.due:'  ·  No deadline'))
 if(r.status==='Done')card.className='done';else if(r.due&&r.due<today)info.className='late'
 card.append(head,info,node('p',r.action))
 if(r.github){const badge=node('small',r.github);badge.style.cssText='display:block;background:#edf2f3;padding:6px 9px;border-radius:7px;margin:8px 0';card.append(badge)}
 if(r.crewNote){const crew=node('div','Crew · '+r.crewNote);crew.style.cssText='margin:10px 0;padding:8px 12px;background:#ecf6ee;border-left:3px solid #31755f;font-size:13px;overflow-wrap:anywhere';card.append(crew)}
 if(r.verdict)card.append(node('p',r.verdict==='pending'?'Awaiting your decision in Inbox':'Inbox · '+r.verdict))
 if(r.notes)card.append(node('small',r.notes))
 const edit=node('details','');edit.open=open===i;edit.append(node('summary','Edit action'))
 const fields={}
 function field(key,label,kind='text',length=80){
 const l=node('label',label),input=node(kind==='area'?'textarea':kind==='select'?'select':'input','')
 if(kind==='select')for(const s of statusList)input.add(new Option(s,s))
 else if(kind==='area')input.rows=3
 else input.type=kind
 input.maxLength=length;input.value=r[key];fields[key]=input;l.append(input);return l
 }
 const team=node('div','');team.className='pair';team.append(field('owner','Owner'),field('due','Due date','date'),field('status','Status','select'))
 const save=node('button','Save action');save.className='primary';save.style.marginTop='10px'
 save.onclick=()=>{const next={...r};for(const [key,input] of Object.entries(fields)){if(!input.value.trim()&&!['due','notes'].includes(key)){input.focus();return}next[key]=input.value.trim()}
 if(next.project!==r.project)delete next.github
 if(commit(rows.map((v,j)=>j===i?next:v))){el('filter').selectedIndex=0;select.selectedIndex=0;draw()}}
 edit.append(field('project','Project','text',120),field('action','Next action','area',1200),team,field('notes','Notes','area',1200),save)
 card.append(edit);list.append(card)
 })
 if(!list.children.length)list.append(node('p','No actions match this view.'))
}
el('project').onchange=el('filter').onchange=()=>draw()
el('add').onclick=()=>{
 const draft={rank:rows.length+1,project:el('project').value||'New project',action:'',notes:'',owner:'Me',due:'',status:'Open'}
 const saved=rows;rows=[...rows,draft];draw(rows.length-1);rows=saved
 const last=el('rows').lastElementChild
 last.querySelector('.line button').remove()
 const save=last.querySelector('details button'),submit=save.onclick
 save.onclick=()=>{rows=[...saved,draft];submit();if(rows.at(-1)===draft)rows=saved}
 last.querySelector('textarea').focus()
}
el('csv').onclick=()=>{
 const fields=['rank','project','action','owner','due','status','notes']
 const quote=v=>'"'+String(v).replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"'
 const box=el('export');box.hidden=false;box.value=[fields.join(','),...rows.map(r=>fields.map(k=>quote(r[k])).join(','))].join('\r\n')
 box.select();el('sync').textContent=document.execCommand('copy')?'CSV copied':'Press Command+C to copy the selected data.'
}
window.addEventListener('message',e=>{
 if(e.source!==parent)return
 if(e.data?.action==='tracker-saved')el('sync').textContent='Canvas updated · Check Dock sync'
 if(e.data?.action!=='tracker-load'||loaded)return
 const data=JSON.parse(e.data.state)
 if(!Array.isArray(data)||!data.every(r=>r&&typeof r.action==='string'&&typeof r.project==='string'))return
 loaded=true;rows=data;el('add').disabled=false;el('sync').textContent='Connected to Dock';draw()
})
</script></body></html>`
