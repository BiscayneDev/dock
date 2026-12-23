// Injected into the same-origin canvas at build delivery. Only completed board
// edits are shared. Zoom, focus and running apps belong to the current device.
export function syncCanvas(){
 const conversationId=new URLSearchParams(location.search).get('thread')
 const cacheKey=key+'/sync'
 let revision=0,dirty=!!(board.items.length||board.lines.length),last=JSON.stringify(board)
 let working=false,conflict=null,debounce,applying=false,loaded=false
 try{
   const cached=JSON.parse(localStorage.getItem(cacheKey))
   if(cached){revision=cached.revision;dirty=cached.dirty}
 }catch{}
 function state(text,warning=false){
   notifyDock('sync',{text,warning,revision})
 }
 function cache(){
   try{
     localStorage.setItem(cacheKey,JSON.stringify({revision,dirty,board}))
     storage=true
   }catch{storage=false}
 }
 function apply(remote){
   const prior=parts()[0]?.id
   const previous=board.items
   applying=true
   try{
     board=remote.snapshot
     last=JSON.stringify(board)
     revision=remote.revision;dirty=false;conflict=null
     active=null;undo=[];selected.clear()
     // A remote note, drawing or position edit must not restart a running preview.
     if(!previous.length)render()
     else{
       const existing=new Map(previous.map(c=>[c.id,c]))
       for(const [index,c] of board.items.entries()){
         const old=existing.get(c.id)
         existing.delete(c.id)
         if(old && c.kind==='html' && old.kind==='html' && c.html===old.html && c.trackerState===old.trackerState && c.name===old.name && c.version===old.version){
           for(const k of Object.keys(old))if(!(k in c))delete old[k]
           board.items[index]=Object.assign(old,c)
           position(old)
         }else{
           if(old)card(old)?.remove()
           paint(c)
         }
       }
       for(const c of existing.values())card(c)?.remove()
       ink();save()
     }
     const selectedCard=board.items.find(c=>c.id===prior)||(reading()?board.items.at(-1):board.items.filter(c=>c.runId).at(-1))
     if(selectedCard){
       if(pickable(selectedCard))selected.add(selectedCard.id);refreshPick()
       if(!prior || prior!==selectedCard.id)center(selectedCard)
       else select(selectedCard)
     }else fit()
     cache()
   }finally{applying=false}
 }
 function edit(){
   if(applying)return
   const next=JSON.stringify(board)
   if(next===last)return
   last=next;dirty=true;cache()
   if(conflict)return
   state('Saving…')
   clearTimeout(debounce)
   debounce=setTimeout(()=>sync(),450)
 }
 async function request(action,keepalive=false){
   const body=JSON.stringify({action,conversationId,revision,snapshot:action==='save'?board:undefined})
   const res=await fetch('/tinker/board',{method:'POST',headers:{'content-type':'application/json','x-tinker':'1'},
      body,keepalive:keepalive&&new Blob([body]).size<60000,signal:AbortSignal.timeout(16000)})
   if(res.status===409)return null
   if(!res.ok)throw Error(String(res.status))
   return res.json()
 }
 function resolve(){
   if(!conflict)return sync()
   panel('Two versions of this canvas','<p>Another device saved changes while you were editing. Choose which layout to keep. You can download this device’s copy first.</p><button class="full" id="backup">Download this copy</button><button class="full" id="useCloud">Use the saved canvas</button><button class="full ink" id="useMine">Keep this device’s canvas</button>')
   $('#backup').onclick=()=>{
     const a=document.createElement('a')
     a.href=URL.createObjectURL(new Blob([last],{type:'application/json'}))
     a.download='Tinker-canvas.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
   }
   $('#useCloud').onclick=()=>{D.close();apply(conflict);state('Synced')}
   $('#useMine').onclick=()=>{D.close();revision=conflict.revision;conflict=null;dirty=true;cache();sync()}
 }
 const canonical=v=>JSON.stringify(v,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?
    Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item)
 async function sync(leaving=false){
   if(working||conflict||drag)return
   working=true
   try{
     if(!loaded || !dirty){
       const remote=await request('read')
       if(remote?.snapshot){
         if(dirty && canonical(remote.snapshot)!==canonical(board)){
           conflict=remote;state('Resolve changes',true);return
         }
         if(!dirty && (building||drag||D.open||document.activeElement?.matches('textarea,iframe')))return
         if(!dirty)apply(remote)
         else{revision=remote.revision;dirty=false;cache()}
       }else if(revision && remote.revision===0){
         revision=0;dirty=true
       }
       loaded=true
     }
     if(dirty){
       const sent=last
       const result=await request('save',leaving)
       if(!result){loaded=false;setTimeout(()=>sync(),150);return}
       revision=result.revision;dirty=sent!==last;cache()
       if(dirty){setTimeout(()=>sync(),200);return}
     }
     state('Synced')
   }catch(err){
     state(err.message==='413'?'Canvas too large':storage?'Saved locally · Retry':'Unsaved · Retry',true)
   }finally{working=false}
 }
 window.addEventListener('message',e=>{
   if(e.origin===location.origin && e.source===parent && e.data?.action==='sync')resolve()
 })
 window.addEventListener('online',()=>sync())
 window.addEventListener('pagehide',()=>{if(dirty)sync(true)})
 document.addEventListener('visibilitychange',()=>{if(!document.hidden||dirty)sync(document.hidden)})
 setInterval(()=>{if(!document.hidden)sync()},20000)
 state('Syncing…');sync()
 return edit
}
