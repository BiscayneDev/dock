// Injected into the same-origin canvas at build delivery. Only completed board
// edits are shared. Zoom, focus and running apps belong to the current device.
export function syncCanvas(scope,start,weekly){
 const conversationId=new URLSearchParams(location.search).get('thread')
 const cacheKey='tinker-05/'+scope+'/sync'
 let revision=0,dirty=false,last=JSON.stringify(board)
 let working=false,conflict=null,debounce,applying=false,loaded=false,started=false,status
 let suspended=false,checkAgain=false,stagedDraft
 function state(text,warning=false){
   if(suspended && !warning)text='Checking workspace…'
   canvasSynced=text==='Synced'
   if(canvasSynced)weekly?.(true)
   // The explicit Dinghy link opens a private, staged brief from the
   // authoritative empty board. Never send cached or conflicted draft data.
   const prompt=stagedDraft
   const dinghyDraft=conversationId && new URLSearchParams(location.search).get('draft')==='dinghy' &&
     canvasSynced && !dirty && !conflict && revision===1 && !board.items.length && !board.lines.length &&
     typeof prompt==='string' && prompt.trim().length>=5 && prompt.length<=1400 ? prompt : undefined
   status={text,warning,revision,...(dinghyDraft!==undefined?{dinghyDraft}:{})}
   notifyDock('sync',status)
 }
 function revoke(){
   canvasSynced=false
   notifyDock('sync',{text:'Access changed · Reload',warning:true,revision,revoked:true})
   revoked=true
   stagedDraft=undefined
   weekly?.(false)
   clearTimeout(debounce)
   document.body.inert=true
   document.body.replaceChildren()
   controller?.abort()
 }
 function restore(remote){
   // No browser reads until the server has authenticated this exact board.
   let cached
   try{cached=JSON.parse(localStorage.getItem(cacheKey))}catch{}
   if(cached?.dirty===true && Number.isSafeInteger(cached.revision) && cached.revision>=0 &&
      Array.isArray(cached.board?.items) && Array.isArray(cached.board.lines)){
     board=cached.board
     delete board.dinghyDraft
     stagedDraft=undefined
     revision=cached.revision
     dirty=canonical(board)!==canonical(remote.snapshot)
     if(dirty && revision!==remote.revision)conflict=remote
   }else board=remote.snapshot
   if(!dirty)revision=remote.revision
   last=JSON.stringify(board)
   applying=true
   try{start();started=true;cache()}finally{applying=false}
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
         if(old && c.kind==='html' && old.kind==='html' && c.html===old.html && c.runId===old.runId && c.trackerState===old.trackerState && c.appState===old.appState && c.name===old.name && c.version===old.version){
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
   if(!started||revoked||applying)return
   const next=JSON.stringify(board)
   if(next===last)return
   last=next;dirty=true;cache()
   if(conflict)return
   state('Saving…')
   clearTimeout(debounce)
   debounce=setTimeout(()=>sync(),450)
 }
 async function request(action,keepalive=false){
   const body=JSON.stringify({action,scope,conversationId,revision,snapshot:action==='save'?board:undefined})
   const res=await fetch('/tinker/board',{method:'POST',headers:{'content-type':'application/json','x-tinker':'1'},
      body,keepalive:keepalive&&new Blob([body]).size<60000,signal:AbortSignal.timeout(16000)})
   if([401,403,404].includes(res.status)){revoke();throw Error('Access')}
   if(res.status===409 && action==='save')return null
   if(!res.ok)throw Error(String(res.status))
   const data=await res.json()
   if(data?.scope!==scope){revoke();throw Error('Scope')}
   if(!Number.isSafeInteger(data.revision)||data.revision<0)throw Error('Revision')
   if(action==='save' && data.revision!==revision+1)throw Error('Save')
   if(action==='read' && data.revision!==revision && data.revision!==0 && !data.snapshot)throw Error('Snapshot')
   // Only the authenticated server response may seed a staged brief. Strip
   // the transient metadata before comparison, caching, editing or export.
   if(action==='read' && data.snapshot){
     const prompt=data.snapshot.dinghyDraft?.prompt
     stagedDraft=undefined
     if(conversationId && new URLSearchParams(location.search).get('draft')==='dinghy' &&
       data.revision===1 && !dirty && !data.snapshot.items?.length && !data.snapshot.lines?.length &&
       typeof prompt==='string' && prompt.trim().length>=5 && prompt.length<=1400)
       stagedDraft=prompt
     delete data.snapshot.dinghyDraft
   }else if(data.revision!==1)stagedDraft=undefined
   return data
 }
 function resolve(){
   if(suspended||!conflict)return sync()
   panel('Two versions of this canvas','<p>Another device saved changes while you were editing. Choose which layout to keep. You can download this device’s layout first. The download excludes private app progress.</p><button class="full" id="backup">Download this copy</button><button class="full" id="useCloud">Use the saved canvas</button><button class="full ink" id="useMine">Keep this device’s canvas</button>')
   $('#backup').onclick=()=>{
     const a=document.createElement('a')
     a.href=URL.createObjectURL(new Blob([JSON.stringify(board,(key,value)=>key==='appState'?undefined:value)],{type:'application/json'}))
     a.download='Tinker-canvas.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
   }
   $('#useCloud').onclick=()=>{D.close();apply(conflict);state('Synced')}
   $('#useMine').onclick=()=>{D.close();revision=conflict.revision;conflict=null;dirty=true;cache();sync()}
 }
 const canonical=v=>JSON.stringify(v,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?
    Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item)
 async function sync(leaving=false){
   if(revoked||working)return
   working=true
   try{
     // Only a fresh board read can unlock a canvas after a tab switch.
     let checked
     if(suspended&&!leaving){
       if(document.hidden)return
       checked=await request('read')
       if(checkAgain || document.hidden || revoked)return
       suspended=false
       document.body.inert=false
       document.body.style.visibility=''
     }
     // A pending conflict must not stop access revalidation.
     if(conflict || drag){
       if(!checked)await request('read')
       if(conflict)state('Resolve changes',true)
       else if(dirty&&!drag)setTimeout(()=>sync(),0)
       return
     }
     if(checked || !loaded || !dirty){
       const remote=checked || await request('read')
       if(!started){
         if(suspended||checkAgain)return
         if(remote.revision===0)remote.snapshot={items:[],lines:[]}
         restore(remote)
         if(conflict){state('Resolve changes',true);return}
       }else if(remote?.snapshot){
         if(dirty && canonical(remote.snapshot)!==canonical(board)){
           conflict=remote;state('Resolve changes',true);return
         }
         if(!dirty && (building||drag||D.open||document.activeElement?.matches('textarea,iframe'))){
           state('New revision · Retry',true);return
         }
         if(!dirty)apply(remote)
         else{revision=remote.revision;dirty=false;cache()}
       }else if(revision && remote.revision===0){
         conflict={revision:0,snapshot:{items:[],lines:[]}}
         state('Resolve changes',true);return
       }
       loaded=true
     }
     if(dirty){
       const sent=last
       const result=await request('save',leaving)
       if(!result){state('Checking changes…');loaded=false;setTimeout(()=>sync(),150);return}
       revision=result.revision;dirty=sent!==last;cache()
       if(dirty){setTimeout(()=>sync(),200);return}
     }
     state('Synced')
   }catch(err){
     if(revoked)return
     if(suspended||!started){state('Canvas unavailable · Retry',true);return}
     state(err.message==='413'?'Canvas too large':storage?'Saved locally · Retry':'Unsaved · Retry',true)
   }finally{
     working=false
     if(checkAgain&&!document.hidden&&!revoked){checkAgain=false;void sync()}
   }
 }
 window.addEventListener('message',e=>{
   if(revoked || e.origin!==location.origin || e.source!==parent)return
   if(e.data?.action==='sync')resolve()
   if(e.data?.action==='hello' && status)notifyDock('sync',status)
 })
 window.addEventListener('online',()=>sync())
 window.addEventListener('pagehide',()=>{if(dirty)sync(true)})
 document.addEventListener('visibilitychange',()=>{
   if(revoked)return
   suspended=true
   weekly?.(false)
   state('Checking workspace…')
   document.body.inert=true
   document.body.style.visibility='hidden'
   if(document.hidden){if(dirty)void sync(true);return}
   if(working)checkAgain=true
   else void sync()
 })
 setInterval(()=>{if(!document.hidden)sync()},20000)
 window.addEventListener('tinker-access-lost',revoke)
 if(!/^[a-f0-9]{64}$/.test(scope)){revoke();return}
 state('Syncing…');sync()
 return edit
}
