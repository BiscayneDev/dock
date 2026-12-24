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

// Only original Dock templates can be upgraded or receive workspace activity.
export const previousWeeklyTemplates = [
  "2c460fef882486f48acb8d334af1f6cca6a973d6502b8e4bccdf96b0bf4e8c20",
  "ee5e799f314ecde65ea8e4d900c59cec2e90eef5d5eec008863e81bf0b09360d",
  "11a1d7466f2beb6cd60be5a6297d601a231c6e221fdd50395f0ae54545644b41",
  "40c0dbc9ee29f6d92d0919a770d14dd316ee07de5b046ff384b22d97a1ac2d12",
  "f92b47deae3ecb7f43ce8f7c163b663d4855f114af23ce58307ec222d27406ef",
]

export const actionDocument = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8">${trackerMeta}<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Weekly actions</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#1c353c;background:#f5f7f8;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--dim:#566d77;--line:#e3e9eb;--teal:#006c64}
button,input,select,textarea{color:inherit;font:inherit;min-width:0}button,select,summary{cursor:pointer}button{background:none;border:0;padding:0;text-align:left}button:hover,summary:hover{color:var(--teal)}:focus-visible{outline:2px solid #018b86;outline-offset:2px}
header{position:relative;isolation:isolate;background:#e5f1f5;overflow:hidden;border-bottom:1px solid #ccdedf}
header svg{position:absolute;right:0;bottom:0;height:100%;width:62%;z-index:-1}
.hero,main,footer{max-width:1460px;margin:auto;padding:0 clamp(16px,3.2vw,50px)}
.hero{padding-block:24px 22px;background:linear-gradient(90deg,#e5f1f5 37%,transparent 66%)}
.eyebrow{font:600 11px/1.4 ui-monospace,monospace;letter-spacing:.115em;text-transform:uppercase;color:#386469}
h1,h2,h3,p{margin:0}h1{font:normal clamp(32px,4vw,49px)/1.12 Georgia,serif;letter-spacing:-.05em;margin:5px 0 11px;color:#132f3b}
h2{font-size:17px;letter-spacing:-.03em}small,footer,time{font-size:12px;color:var(--dim)}strong{font-weight:600}
.flex,nav,footer,.summary,.numbers,.meta,.title,.controls{display:flex;align-items:center;gap:8px}
.summary{gap:18px;flex-wrap:wrap;font-size:13px;color:#415d66}
.summary strong{color:#163a43;font-size:16px}
.summary button{display:flex;align-items:center;gap:5px}
.summary button:last-child strong{color:#a13b19}
main{display:grid;grid-template-columns:minmax(0,1.95fr) minmax(285px,1fr);gap:clamp(16px,2.2vw,34px);padding-top:20px;align-items:start}
nav,footer,.title{justify-content:space-between}
nav{flex-wrap:wrap;min-height:34px;margin-bottom:12px}
.panel,dialog{background:#fff;border:1px solid #dfe6e8;border-radius:16px;box-shadow:0 2px 4px #103e4704}
.panel{overflow:hidden}
aside{display:grid;gap:16px}
aside .panel{padding:16px 18px}
.title{margin-bottom:9px}
.count{background:#ffebdc;color:#a53b12;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:600}
select,input,textarea,.button{border-radius:9px;background:white;border:1px solid #d6e1e4;padding:7px 10px;max-width:100%}
.controls{gap:6px;flex-wrap:wrap}.controls select,.button{font-size:12px;font-weight:500}
.controls select{max-width:132px;height:32px}
.primary{background:#0a544e;border-color:#0a544e;color:white;font-weight:550}.primary:hover{background:#093f3d;color:white}
.row{padding:16px 18px;display:grid;align-items:start;gap:12px;grid-template-columns:38px minmax(0,1fr) auto;width:100%;transition:background .15s}
.row+.row,.entry+.entry{border-top:1px solid var(--line)}
.row:hover,.entry:hover{background:#f7fafb;color:inherit}
.glyph,.avatar{display:grid;place-items:center;font-weight:600;flex:none;background:var(--wash);color:var(--tone)}
.glyph{width:38px;height:38px;border-radius:11px}
.avatar{border-radius:100%;width:29px;height:29px;font-size:12px}
.copy{min-width:0;display:grid;gap:4px;align-self:center}
.name{letter-spacing:-.018em;font-size:15px}
.clip{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.action,.entry b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;font-size:13px;color:#364e5a;line-height:1.42;font-weight:400}
.meta{flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--dim);margin-top:3px}
.meta .late,.bad{color:#b04017}
.pill{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;font-size:11px;font-weight:550;border-radius:7px;color:#506070;background:#eff2f6;white-space:nowrap}
.pill:before{content:"";width:6px;height:6px;background:currentColor;border-radius:50%}
.moving{background:#e2efff;color:#245aab}.done{background:#ddf5eb;color:#10654f}.waiting{background:#fff0db;color:#99410d}
.trend{display:grid;justify-items:end;gap:5px}.trend small{font-size:11px}
.bars{display:flex;align-items:end;height:25px;gap:3px}
.bars i{display:block;background:var(--tone);border-radius:3px;width:7px}
.entry{display:flex;width:100%;align-items:flex-start;gap:10px;padding:10px 0;overflow-wrap:anywhere}
.entry .copy{flex:1;gap:3px}.entry strong{font-size:13px}.entry b{font-weight:500}
.entry time{margin-left:auto;font-size:11px;white-space:nowrap}
.entry .arrow{align-self:center;color:#708791}
.subtle{color:var(--teal);font-size:12px;font-weight:550}
.live{font-size:12px;color:var(--teal)}
.empty{padding:14px;font-size:13px;color:var(--dim)}
footer{padding-block:18px;flex-wrap:wrap}footer button{font-size:12px}
dialog{width:min(92vw,580px);max-height:92vh;overflow:auto;padding:24px;color:inherit;box-shadow:0 20px 90px #10243530}
dialog::backdrop{background:#0f293c58;backdrop-filter:blur(3px)}
dialog h2{font-size:21px;overflow-wrap:anywhere}dialog p{margin:10px 0 18px;overflow-wrap:anywhere;white-space:pre-wrap}
dialog h3{margin-top:18px;font-size:13px;color:var(--dim)}
dialog .close{font-size:22px;line-height:1;padding:4px}
.note{background:#ecf7f3;border-radius:10px;color:#23574b;padding:13px;font-size:13px}
label{display:grid;gap:5px;color:var(--dim);font-size:12px;margin:10px 0;flex:1;min-width:105px}
label>*{font-size:14px;color:#1c353c}textarea{resize:vertical;width:100%}.pair{display:flex;flex-wrap:wrap;gap:8px}
#export{width:90%;display:block;margin:auto} [hidden]{display:none!important}
details{margin-top:13px}summary{font-size:13px;color:var(--dim);padding:6px}
@media(max-width:920px){main{grid-template-columns:1fr}aside{grid-template-columns:repeat(2,minmax(0,1fr));grid-row:1;align-items:start}aside .panel{max-height:210px;overflow:auto}}
@media(max-width:600px){header svg{width:65%;opacity:.7}.hero{padding-block:18px;background:linear-gradient(90deg,#e5f1f5 40%,transparent 100%)}.summary{gap:6px 12px;background:#e5f1f5e8;width:fit-content;border-radius:6px;padding:3px 6px;font-size:12px}.summary strong{font-size:13px}aside{display:flex;overflow-x:auto;scroll-snap-type:x mandatory}aside .panel{min-width:86%;scroll-snap-align:start;max-height:168px}main{padding-top:12px;gap:12px}.row{padding:12px;gap:8px;grid-template-columns:minmax(0,1fr) auto}.glyph{display:none}.controls select{max-width:100px}.controls{width:100%}.controls button{margin-left:auto}.meta{gap:4px 8px}}

.home .hero{padding-block:clamp(23px,4vh,46px);background:linear-gradient(90deg,#e5f1f5 38%,transparent 70%)}
.home header svg{width:65%;mask-image:linear-gradient(90deg,transparent,#000 28%)}
.home .eyebrow{display:flex;align-items:center;gap:10px}
.home .eyebrow:before{content:"";width:19px;height:1px;background:currentColor}
#start{position:absolute;right:clamp(16px,3vw,44px);bottom:24px;display:flex;align-items:center;gap:10px;box-shadow:0 3px 13px #0d35483b;border:1px solid #ffffff4d;background:#103a42;color:white;border-radius:13px;padding:12px 18px;font-size:14px;font-weight:600;transition:transform .18s,background .18s}
#start:hover{background:#095d56;transform:translateY(-1px)}
#start span{color:#bcf5cf;font-size:19px;line-height:1}
.home main{padding-top:clamp(16px,3vh,34px)}
.home .row{padding:clamp(12px,1.8vh,20px) 18px}
.home .panel{border-radius:17px}
.home .summary{gap:16px}
.home .entry{padding:9px 0}
.home .action{-webkit-line-clamp:2}
.home .row:focus-visible{outline-offset:-3px}
.home .subtle:hover{text-decoration:underline}
.home .meta{margin-top:1px}
.home .name{font-size:16px}
.home .title .button{margin-left:auto}
.home #team .entry b{-webkit-line-clamp:1}
.home #attention .entry b{-webkit-line-clamp:2}
.home #crew button.entry:hover{background:#f2f8f7}
.home .controls{gap:7px}
.home #quick{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:16px}
.home #quick button{font-size:12px}
.home #quick .subtle{padding:7px 0;margin-right:auto}
.home #quick .button{background:transparent}
.home #quick .button:hover{background:white}
.home #detail .flex{flex-wrap:wrap}
.home #sync{overflow-wrap:anywhere}
.home #directory .entry .subtle{white-space:nowrap}
.home .panel .entry .copy{min-width:0}
@media(min-width:921px) and (max-height:740px){.home .hero{padding-block:19px}.home h1{font-size:40px}.home .row{padding:11px 14px}.home .entry{padding:7px 0}.home aside{gap:12px}.home aside .panel{padding:12px 16px}}
@media(min-width:770px) and (max-width:920px){
 .home main{grid-template-columns:minmax(0,1.7fr) minmax(256px,1fr);gap:14px;padding:16px}
 .home aside{display:grid;grid-template-columns:1fr;grid-row:auto}
 .home aside .panel{max-height:none;padding:12px}
 .home .hero{padding:20px}.home .row{padding:12px;gap:9px}
 .home .controls{width:100%}.home #add{margin-left:auto}
 .home .summary{gap:11px}
}
@media(max-width:769px){
 .home .hero{padding:20px 16px;background:linear-gradient(90deg,#e5f1f5 33%,#e5f1f533 96%)}
 .home .summary{gap:9px;font-size:12px;width:fit-content;background:#e5f1f5ed;padding:4px;border-radius:8px}
 .home #start{right:15px;top:16px;bottom:auto;padding:9px 12px;font-size:13px}
 .home h1{margin-top:14px}
 .home .row{padding:13px}
 .home main{padding-inline:14px}
 .home .eyebrow{font-size:10px;letter-spacing:.05em}
 .home aside .panel{padding:12px 15px}
 .home .entry{padding:7px 0}
}
@media(max-width:460px){
 .home .hero{padding-top:16px}.home #start{top:10px;padding:8px 10px}
 .home header svg{width:48%;opacity:.52}
 .home .summary{font-size:11px;gap:7px;line-height:1.3}
 .home .summary strong{font-size:12px}
 .home .controls{gap:4px}.home .controls select{max-width:32%;padding-inline:5px}
 .home .button{padding:8px}.home .eyebrow:before{display:none}
}
@media(prefers-reduced-motion:no-preference){.home .panel{animation:rise .32s ease-out both}.home #team{animation-delay:.08s}@keyframes rise{from{opacity:0;transform:translateY(5px)}}}

@media(min-width:601px) and (max-width:769px){
 .home aside .panel{max-height:none}
 .home aside .title{margin-bottom:3px}
 .home #attention .entry b{-webkit-line-clamp:1}
 .home aside .entry{padding:5px 0;gap:7px}
 .home aside .entry .copy{gap:1px}
 .home aside .entry .avatar{width:25px;height:25px}
 .home aside .subtle{margin-top:6px}
 .home .hero{padding-block:14px}
 .home h1{margin-block:9px 6px}
 .home main{padding-top:13px;gap:13px}
}
/* Home brings the decision queue forward. The standalone tracker keeps its original layout. */
.home main{grid-template-columns:minmax(0,1.6fr) minmax(288px,1fr);gap:20px 24px}
.home aside{display:contents}
.home #attention{grid-area:1/1}
.home #team{grid-area:1/2/3/3}
.home #projects{grid-area:2/1;min-width:0}
.home aside .panel{max-height:none;padding:16px 18px}
.home #attention .title{justify-content:flex-start}
.home #inbox{margin-left:auto}
.home .entry .arrow{color:var(--teal);font-size:13px;font-weight:600}
.home #attention .entry b{font-weight:600;font-size:15px;line-height:1.4;color:#173542;-webkit-line-clamp:3}
.home #attention .entry small{color:#8c451c}
.home #team .entry b{font-size:14px;-webkit-line-clamp:2}
.home #team .entry{padding:14px 0}
.home .run{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.home .failure{color:#9a3316;background:#ffebe4}
.home #team .live{color:var(--dim)}
.home .summary button{min-height:30px}
.home .summary button:last-child strong{color:inherit}
.home .summary .urgent{font-weight:600;color:#953815}
.home button:focus-visible{outline:3px solid #127776;outline-offset:-3px}
@media(max-width:980px){.home main{gap:14px;grid-template-columns:minmax(0,1.4fr) minmax(255px,1fr)}}
@media(max-width:769px){
 .home main{display:flex;flex-direction:column;align-items:stretch}
 .home aside .panel{padding:12px 14px}
 .home #team .entry{padding:9px 0}
 .home .controls select,.home .controls button,.home .subtle,.home #start{min-height:44px}
 .home #attention .title{margin:0}
 .home .summary{gap:6px 12px}
 .home h1{margin-top:20px}
 .home #attention .entry b{font-size:14px}
 .home #team .title{margin-bottom:0}
 .home #team .entry .avatar{display:none}
}
</style></head><body>
<header>
<svg viewBox="0 0 700 170" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
<defs>
 <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#aecfe3"/><stop offset=".75" stop-color="#fff1ce"/></linearGradient>
 <linearGradient id="sea" x2="0" y2="1"><stop stop-color="#83c6ca"/><stop offset="1" stop-color="#4995a7"/></linearGradient>
 <pattern id="waves" width="96" height="13" patternUnits="userSpaceOnUse"><path d="M3 5h24m12 5h30m6-8h12" stroke="#ecffff" opacity=".34" stroke-linecap="round"/></pattern>
</defs>
<path fill="url(#sky)" d="M0 0h700v170H0z"/>
<circle cx="473" cy="73" r="33" fill="#fff2bd"/>
<path fill="#eaf3f2" opacity=".76" d="M82 46q15-7 42-6 18-21 58-12 27-20 66 2 18-1 42 12l64 4zm375-22q24-4 41-4 42-17 61-2l55 6z"/>
<path fill="#97b9c2" d="M0 80l86-24 37 16 58-5 64 30 67-17 65 26 101-4 111-50 27 8 84-28v98H0z"/>
<path fill="#598f9d" d="M0 71l87-7 119 14 54 18 113 14 142-4 42-18 45-1 98-34v74H0z"/>
<path fill="url(#sea)" d="M0 107h700v63H0z"/><path fill="url(#waves)" d="M0 107h700v63H0z"/>
<path stroke="#fff1c6" stroke-width="2" opacity=".83" d="M446 109h54m-45 4h36m-50 5h51m-29 6h19m-38 9h44m-11 7h22m-48 9h30m-13 8h13"/>
<path fill="#245c68" d="M700 71l-61 6-25 19-44 12-21 5 151 3z"/>
<path fill="#123e4b" d="M700 92l-23 3-18 15-47 9 88 4z"/>
<g transform="translate(602 61)"><path fill="#fff9e7" d="M0 38l4-30h8l4 30z"/><path fill="#ad5943" d="M3 14h10l1 6H2zM1 8h14L8 1z"/><path fill="#234553" d="M4 8h8v5H4zM6 31h4v7H6z"/></g>
<g transform="translate(353 57)"><path fill="#fffdf1" d="M41 0Q30 34 4 58h37z"/><path fill="#f3d8aa" d="M45 15v43h24z"/><path fill="#123d4c" d="M0 62h78L67 71H13z"/><path stroke="#c9eceb" d="M-9 73h88m-57 4h43m-60 4h27"/></g>
<path stroke="#315768" stroke-width="1.6" fill="none" d="M300 33q8-2 12 5 4-6 12-5m9-11q5-1 8 4 2-4 9-4m169 22q6-1 9 4 4-5 9-4"/>
<path fill="#184852" d="M700 128l-58 9-26 14-41 2-52 17h177z"/>
</svg>
<div class="hero"><div id="week" class="eyebrow"></div><h1 id="headline">Weekly overview</h1><div class="summary" id="summary"></div></div>
<button hidden id="start"><span>✳</span> Brief crew</button>
</header>
<main>
<section id="projects"><nav><div class="flex"><h2>Projects</h2><button id="browse" class="subtle">View all →</button></div><div class="controls">
<select id="project" aria-label="Project"></select><select id="filter" aria-label="Show actions"><option>All actions</option><option>Open</option><option>In progress</option><option>Done</option><option>Due today</option><option>Overdue</option></select>
<button id="add" class="button primary" disabled>＋ Action</button></div></nav>
<div class="panel" id="rows"></div>
<div id="quick" hidden><button class="subtle" id="tracker">Open in Tinker ↗</button><button class="button" id="review">Weekly review →</button></div>
<dialog id="directory"><div class="title"><h2>All projects</h2><button class="close" aria-label="Close projects" id="dismiss">×</button></div>
<input id="find" type="search" aria-label="Search projects" placeholder="Find a project…" style="width:100%"><div id="otherRows"></div></dialog>
</section>
<aside>
<section class="panel" id="attention"><div class="title"><h2>Needs you</h2><span id="pending" class="count">…</span><button class="subtle" id="inbox">Open Inbox →</button></div>
<div id="decisions" aria-live="polite">Checking Inbox…</div></section>
<section class="panel" id="team"><div class="title"><h2>Crew activity</h2><span class="live" id="active"></span></div>
<div id="crew">Checking crew…</div></section>
</aside></main>
<footer><span id="sync" role="status">Loading weekly actions…</span><span id="asof"></span><button id="csv">Copy CSV</button></footer>
<textarea id="export" aria-label="CSV export" hidden readonly rows="5"></textarea>
<dialog id="detail" aria-labelledby="heading"></dialog>
<script>
const el=id=>document.getElementById(id),statusList=['Open','In progress','Done']
let homeRevision=0,home=false,editable=true,stale=false,pendingSave=false
function send(action,fields={}){parent.postMessage({action,...fields},'*')}
function brief(project='',goal='',id=''){send('home-crew',{project,goal,brief:id})}
el('start').onclick=()=>brief(el('project').value)
el('tracker').onclick=()=>send('home-tracker')
el('review').onclick=()=>send('home-work')
let directory=[],notice="Loading projects…"
let rows=[],loaded=false,overview=null,failed=false,more=false,moreCrew=false,at=null
const node=(tag,text='',cls='')=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n}
function button(text,fn,cls=''){const n=node('button',text,cls);n.onclick=fn;return n}
function day(){const d=new Date();return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)}
function date(d){return new Date(d+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'})}
function age(d){const m=Math.max(0,Math.floor((Date.now()-Date.parse(d))/60000));return m<1?'Just now':m<60?m+'m ago':m<1440?Math.floor(m/60)+'h ago':Math.floor(m/1440)+'d ago'}
function openInbox(decision){parent.postMessage({action:'weekly-inbox',decision},'*')}
el('inbox').onclick=()=>openInbox()
const palette=[['#dce9fd','#3467b0'],['#d8f1eb','#087668'],['#efe7ff','#7544ad'],['#ffead7','#ac541d']]
function tone(n,i){const [wash,color]=palette[i%4];n.style.setProperty('--wash',wash);n.style.setProperty('--tone',color)}
function badge(r){return node('span',r.verdict==='pending'?'In review':r.status,'pill '+(r.verdict==='pending'?'waiting':r.status==='Done'?'done':r.status==='In progress'?'moving':''))}
function git(r){
 const m=/GitHub · (\w+) · ([\d-]+) · (\d+) open issues \+ PRs · (\d+)(\+?) PRs/.exec(r.github||'')
 if(!m)return r.github||''
 const prs=Number(m[4]),issues=Number(m[3])-prs
 return prs+m[5]+' PR'+(prs===1?'':'s')+'  ·  '+(m[5]||issues<0?m[3]+' open items':issues+' issue'+(issues===1?'':'s'))+'  ·  '+date(m[2])
}
function summary(){
 const box=el('summary');box.replaceChildren()
 const now=new Date(),monday=new Date(now);monday.setDate(now.getDate()-(now.getDay()+6)%7)
 const sunday=new Date(monday);sunday.setDate(monday.getDate()+6)
 const fmt=d=>d.toLocaleDateString('en-US',{month:'short',day:'numeric'})
 el('week').textContent=fmt(monday)+' – '+fmt(sunday)+', '+sunday.getFullYear()
 if(home)el('week').textContent=now.toLocaleDateString('en-US',{weekday:'long',month:'short',day:'numeric'})
 const projects=home&&!editable?directory.length:new Set(rows.map(r=>r.project)).size
 const done=rows.filter(r=>r.status==='Done').length
 const progress=rows.filter(r=>r.status==='In progress').length
 for(const [n,label,filter] of [[projects,'projects','All actions'],[progress,'in progress','In progress'],[done+'/'+rows.length,'done','Done']]){
   if(home&&!editable){
     if(filter==='All actions')box.append(button('Browse projects →',()=>el('browse').click()))
     continue
   }
   const b=button('',()=>{el('project').value='';el('filter').value=filter;draw();if(home)el('filter').focus()})
   b.append(node('strong',n),label);box.append(b)
 }
 const n=el('pending').textContent
 if(n!=='…'&&n!=='—'){
   const b=button('',()=>{el('attention').scrollIntoView({block:'nearest'});el('inbox').focus({preventScroll:true})})
   if(Number(n)>0)b.classList.add('urgent')
   b.append(node('strong',n),n==='1'?'needs you':'need you');box.append(b)
 }
}
function draw(){
 const list=el('rows'),select=el('project'),prev=select.value,today=day()
 select.replaceChildren(new Option('All projects',''))
 for(const p of new Set(rows.map(r=>r.project)))select.add(new Option(p,p))
 select.value=rows.some(r=>r.project===prev)?prev:''
 list.replaceChildren()
 rows.forEach((r,i)=>{
   const filter=el('filter').value
   if((select.value&&select.value!==r.project)||(filter==='Overdue'?(!r.due||r.due>=today||r.status==='Done'):filter==='Due today'?r.due!==today||r.status==='Done':filter!=='All actions'&&r.status!==filter))return
   const card=button('',()=>show(i),'row'),icon=node('span','','glyph'),copy=node('span','','copy'),trend=node('span','','trend')
   tone(card,i)
   const paths=['M4 17h16l-3 3H7zM11 3v11H4zm3 4v7h5z','M3 12l9-8 9 8-9 8zM8 12l4-4 4 4-4 4z','M3 9l9-5 9 5-9 5zM3 13l9 5 9-5M3 17l9 5 9-5','M4 19L12 4l8 15-8-5z']
   icon.innerHTML='<svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[i%4]+'" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>'
   const title=node('strong',r.project.split('/').at(-1),'name clip');title.title=r.project
   copy.append(title,node('span',r.action,'action'))
   const meta=node('span','','meta')
   if(r.github)meta.append(node('span',git(r),'clip'+(r.github.includes('failed')?' bad':'')))
   if(r.owner&&r.owner!=='Me')meta.append(node('span',r.owner))
   if(r.due&&r.status!=='Done')meta.append(node('span',(r.due<today?'Overdue · ':'Due ')+date(r.due),r.due<=today?'late':''))
   if(r.crewNote)meta.append(node('span','Crew note','subtle'))
   copy.append(meta);trend.append(badge(r))
   if(r.activity?.days?.length===7){
     const bars=node('span','','bars'),days=r.activity.days,max=Math.max(...days,1)
     const sum=days.reduce((a,b)=>a+b,0)
     const desc=sum+(r.activity.limited?'+':'')+' commit'+(sum===1?'':'s')+' · 7d'
     bars.setAttribute('role','img');bars.setAttribute('aria-label',desc)
     bars.title='UTC through '+r.activity.through+' · '+days.join(' / ')
     days.forEach((v,j)=>{
       const bar=node('i');bar.style.height=(v?4+Math.sqrt(v/max)*19:3)+'px';if(!v)bar.style.opacity='.16'
       bar.title=new Date(Date.parse(r.activity.through)-(6-j)*86400000).toISOString().slice(0,10)+' · '+v+' commits'
       bars.append(bar)
     })
     trend.append(bars,node('small',desc))
   }
   card.append(icon,copy,trend);list.append(card)
 })
 if(!list.children.length)list.append(node('p',rows.length?'No actions match these filters.':'Choose a project to brief your crew, or start a weekly review.','empty'))
 if(home&&!editable)untracked()
 renderActivity()
}
function untracked(){
 const list=el('rows');if(!directory.length)return
 list.replaceChildren()
 for(const [i,p] of directory.slice(0,8).entries()){
   const card=button('',()=>brief(p.name),'row'),copy=node('span','','copy')
   tone(card,i)
   copy.append(node('strong',p.name,'name clip'),node('small',p.detail||p.source,'clip'))
   card.append(node('span',p.name.split('/').pop().slice(0,1).toUpperCase(),'glyph'),copy,node('span','Brief crew →','subtle'));list.append(card)
 }
}
function renderActivity(){
 const inbox=el('decisions'),crew=el('crew')
 const attention=[...overview?.attention||[]]
 rows.forEach((r,i)=>{
   if(r.verdict==='pending'&&!attention.some(d=>d.id===r.decision))attention.push({title:'Start '+r.project+'?',id:r.decision,label:'Decision'})
   if(r.due&&r.due<=day()&&r.status!=='Done')attention.unshift({index:i,title:r.project+' · '+r.action,label:r.due<day()?'Overdue':'Due today'})
   if(r.github?.includes('Refresh failed'))attention.push({index:i,title:r.project,label:'Check GitHub sync'})
 })
 inbox.replaceChildren();crew.replaceChildren()
 el('pending').textContent=failed||overview?.partial?'—':overview?String(attention.length):'…'
 if(failed||overview?.partial)inbox.append(node('small','Inbox may be incomplete. Open Inbox to verify.','bad'))
 if(!attention.length&&!failed&&!overview?.partial)inbox.append(node('p',overview?'No approvals or actions due.':'Checking Inbox…','empty'))
 if(home)attention.sort((a,b)=>Number(a.index!=null)-Number(b.index!=null))
 for(const d of attention.slice(0,more?undefined:3)){
   const b=button('',()=>d.index!=null?show(d.index):home&&d.brief?brief('','',d.brief):openInbox(d.id),'entry')
   const text=node('span','','copy')
   const m=/^Open draft PR in ([^:]+): (.+)/.exec(d.title)
   text.append(node('small',m?'Draft PR · '+m[1].split('/').pop():d.label),node('b',m?m[2]:d.title))
   b.append(text,node('span',home?(d.index!=null?'View →':'Review →'):'↗','arrow'));inbox.append(b)
 }
 if(attention.length>3)inbox.append(button(more?'Less':'Show all '+attention.length,()=>{more=!more;renderActivity()},'button'))
 const runs=[...overview?.crew||[]]
 const priority={failed:0,awaiting_approval:1,running:2,leased:3,queued:4}
 if(home)runs.sort((a,b)=>(priority[a.status]??5)-(priority[b.status]??5))
 const running=runs.filter(r=>r.status==='running').length
 const waiting=runs.filter(r=>['awaiting_approval','queued','leased'].includes(r.status)).length
 el('active').textContent=failed||overview?.crewPartial?'Unavailable':overview?(running?running+' running':waiting?'Work pending':'No active runs'):''
 if(failed||overview?.crewPartial)crew.append(node('small','Crew activity may be incomplete.','bad'))
 if(!runs.length&&!failed&&!overview?.crewPartial)crew.append(node('p',overview?'No crew runs in the last 7 days.':failed?'Could not reach Dock.':'Checking crew…','empty'))
 const states={running:'Running',leased:'Starting',queued:'Queued',awaiting_approval:'Waiting',succeeded:'Completed',failed:'Failed',cancelled:'Cancelled'}
 for(const r of runs.slice(0,moreCrew?undefined:home?4:3)){
   const line=home&&r.brief?button('',()=>brief('','',r.brief),'entry'):node('div','','entry'),text=node('span','','copy'),head=node('span','','flex'),avatar=node('span',r.name.slice(0,1).toUpperCase(),'avatar')
   tone(avatar,r.name.charCodeAt(0))
   head.append(node('strong',r.name),node('time',age(r.at)))
   if(home){
     const color={running:'moving',failed:'failure',awaiting_approval:'waiting',succeeded:'done'}
     head.classList.add('run')
     head.append(node('span',states[r.status]||r.status,'pill '+(color[r.status]||'')))
     text.append(head,node('b',r.task))
   }else text.append(head,node('b',(states[r.status]||r.status)+' · '+r.task,r.status==='failed'?'bad':''))
   line.append(avatar,text);crew.append(line)
 }
 if(runs.length>(home?4:3))crew.append(button(moreCrew?'Show less':'More activity ↓',()=>{moreCrew=!moreCrew;renderActivity()},'subtle'))
 drawDirectory()
 el('asof').textContent=at?'GitHub synced '+age(at)+' · Commits in UTC':''
 summary()
}
function drawDirectory(){
 const all=new Map(directory.map(p=>[p.name,p]))
 for(const r of rows)if(!all.has(r.project))all.set(r.project,{name:r.project})
 const pane=el('otherRows');pane.replaceChildren()
 el('browse').textContent='View all '+all.size+' →'
 if(notice)pane.append(node('p',notice,'empty'))
 for(const p of all.values()){
   if(!p.name.toLowerCase().includes(el('find').value.toLowerCase()))continue
   const i=rows.findIndex(r=>r.project===p.name)
   const item=button('',()=>{el('directory').close();if(home&&i<0)brief(p.name);else show(i,p.name)},'entry')
   const copy=node('span','','copy')
   copy.append(node('strong',p.name),node('small',[p.source,p.updated_at?age(p.updated_at):'',p.detail].filter(Boolean).join(' · '),'clip'))
   item.append(copy,i<0?node('span',home?'Brief crew →':'＋ Action','subtle'):badge(rows[i]));pane.append(item)
 }
 if(!pane.children.length)pane.append(node('p','No projects match.','empty'))
}
el('browse').onclick=()=>{el('find').value='';drawDirectory();el('directory').showModal();el('find').focus()}
el('find').oninput=drawDirectory
el('dismiss').onclick=()=>el('directory').close()
function commit(next){
 if(home&&(pendingSave||stale||!editable)){el('sync').textContent=stale?'This tracker changed. Reopen Home before saving.':'Waiting for sync…';return false}
 const state=JSON.stringify(next)
 if(state.length>120000){el('sync').textContent='Tracker full. Shorten a note and retry.';return false}
 if(home){pendingSave=true;el('add').disabled=true}rows=next;el('sync').textContent='Saving…';parent.postMessage({action:'tracker-save',state,revision:homeRevision},'*');el('export').hidden=true;return true
}
function show(i,project='',editing=false){
 const dialog=el('detail'),isNew=i<0
 const r=isNew?{rank:Math.max(0,...rows.map(r=>r.rank))+1,project:project||el('project').value,action:'',notes:'',owner:'Me',due:'',status:'Open'}:rows[i]
 const head=node('div','','title'),heading=node('h2',isNew?'New action':r.project);heading.id='heading'
 const close=button('×',()=>dialog.close(),'close');close.setAttribute('aria-label','Close')
 head.append(heading,close);dialog.replaceChildren(head)
 function save(next){
   if(next.project!==r.project){delete next.github;delete next.activity}
   if(commit(isNew?[...rows,next]:rows.map((v,j)=>j===i?next:v))){
     dialog.close();el('filter').selectedIndex=0;el('project').selectedIndex=0;draw()
   }else dialog.append(node('p',el('sync').textContent,'bad'))
 }
 if(!editing&&!isNew){
   const meta=node('div','','flex');meta.append(badge(r),node('small',r.owner+(r.due?' · Due '+date(r.due):' · No deadline')))
   dialog.append(meta,node('p',r.action))
   if(r.github)dialog.append(node('h3','GitHub · '+git(r)),node('p',[r.activity?.latest,r.github.split(' · ')[1]].filter(Boolean).join(' · ')))
   if(r.crewNote)dialog.append(node('h3','Crew note'),node('p',r.crewNote,'note'))
   if(r.notes)dialog.append(node('h3','Your notes'),node('p',r.notes))
   if(r.verdict)dialog.append(node('p','Inbox · '+r.verdict))
   const controls=node('div','','flex')
   if(r.verdict==='pending')controls.append(button('Review in Inbox →',()=>openInbox(r.decision),'button primary'))
   else controls.append(button('Edit action',()=>show(i,'',true),'button primary'),button(r.status==='Done'?'Reopen':'Mark done',()=>save({...r,status:r.status==='Done'?'Open':'Done'}),'button'))
   if(home)controls.append(button('Brief crew →',()=>{dialog.close();brief(r.project,r.action)},'button primary'))
   dialog.append(controls)
 }else{
 const fields={}
 function field(key,label,kind='text',length=80){
 const l=node('label',label),input=node(kind==='area'?'textarea':kind==='select'?'select':'input','')
 if(kind==='select')for(const s of statusList)input.add(new Option(s,s))
 else if(kind==='area')input.rows=3
 else input.type=kind
 input.maxLength=length;input.value=r[key];fields[key]=input;l.append(input);return l
 }
 const team=node('div','');team.className='pair';team.append(field('owner','Owner'),field('due','Due date','date'),field('status','Status','select'))
 const submit=button('Save action',()=>{
   const next={...r}
   for(const [key,input] of Object.entries(fields)){
     if(!input.value.trim()&&!['due','notes'].includes(key)){input.focus();input.setCustomValidity('Please complete this field.');input.reportValidity();input.oninput=()=>input.setCustomValidity('');return}
     next[key]=input.value.trim()
   }
   save(next)
 },'button primary')
 dialog.append(field('project','Project','text',120),field('action','Next action','area',1200),team,field('notes','Notes','area',1200),submit)
 }
 if(!dialog.open)dialog.showModal()
 dialog.scrollTop=0
}
el('project').onchange=el('filter').onchange=()=>draw()
el('add').onclick=()=>show(-1)
el('csv').onclick=()=>{
 const fields=['rank','project','action','owner','due','status','notes']
 const quote=v=>'"'+String(v).replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"'
 const box=el('export');box.hidden=false;box.value=[fields.join(','),...rows.map(r=>fields.map(k=>quote(r[k])).join(','))].join('\r\n')
 box.select();el('sync').textContent=document.execCommand('copy')?'CSV copied':'Press Command+C to copy the selected data.'
}
window.addEventListener('message',e=>{
 if(e.source!==parent)return
 if(e.data?.action==='home-ready'){
   el('headline').textContent='Company overview'
   el('projects').before?.(el('attention').parentElement)
   home=true;homeRevision=e.data.revision;editable=e.data.editable;document.body.classList.add('home')
   el('start').hidden=el('quick').hidden=false
   for(const id of ['tracker','add','csv','project','filter'])el(id).hidden=!editable
   if(e.data.unavailable)el('sync').textContent='Tracker unavailable. Reload to reconnect.'
 }
 if(e.data?.action==='home-saved'){homeRevision=e.data.revision;pendingSave=false;el('add').disabled=false;el('sync').textContent='Saved to Dock'}
 if(e.data?.action==='home-offline'&&!stale&&!pendingSave)el('sync').textContent='Refresh interrupted · Showing last saved actions'
 if(e.data?.action==='home-connected'&&!stale&&!pendingSave)el('sync').textContent='Connected to Dock'
 if(e.data?.action==='home-conflict'){
   stale=true;pendingSave=false;el('sync').textContent='Not saved. Copy your edits before reloading.'
   const warning=node('div','This tracker changed or the connection failed. Your edits are not saved. Copy your actions before reloading. ','empty bad')
   warning.append(button('Copy CSV',()=>el('csv').click(),'button'))
   el('rows').before(warning)
 }
 if(e.data?.action==='home-update'&&!stale&&!pendingSave){
   if(el('detail').open){el('detail').onclose=()=>{el('detail').onclose=null;if(!pendingSave&&!stale){homeRevision=e.data.revision;rows=JSON.parse(e.data.state);draw()}};return}
   homeRevision=e.data.revision;rows=JSON.parse(e.data.state);at=e.data.at;draw()
 }
 if(e.data?.action==='weekly-directory'){directory=e.data.projects||[];notice=e.data.notice;drawDirectory();if(home&&!editable){untracked();summary()}}
 if(e.data?.action==='weekly-data'){failed=false;overview=e.data.overview;at=e.data.at;renderActivity()}
 if(e.data?.action==='weekly-error'){failed=true;renderActivity()}
 if(e.data?.action==='tracker-saved')el('sync').textContent='Saved locally · Check Dock sync'
 if(e.data?.action!=='tracker-load'||loaded)return
 const data=JSON.parse(e.data.state)
 if(!Array.isArray(data)||!data.every(r=>r&&typeof r.action==='string'&&typeof r.project==='string'))return
 loaded=true;rows=data;el('add').disabled=!editable;if(editable)el('sync').textContent='Connected to Dock';draw()
})
</script></body></html>`
