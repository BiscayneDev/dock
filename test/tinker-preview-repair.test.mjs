import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source=readFileSync(new URL('../app/tinker/canvas.html',import.meta.url),'utf8')
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)))
const first='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const repair='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const prior='cccccccc-cccc-4ccc-cccc-cccccccccccc'
const revision={runId:first,html:'<!doctype html><title>My tool</title><script>broken</script>',parentRunId:prior,requiredLabels:['Reset']}
const repaired={runId:repair,html:'<!doctype html><title>My repaired tool</title><script>fixed</script>',parentRunId:first,requiredLabels:['Reset']}
function fixture({approve=true, secondFails=false, stale=false, direct=false, stop=false, lost=false, notes=[], issue='untrusted iframe text'}={}){
 const calls=[],reports=[],confirms=[],notices=[],checks=[]
 const original={id:'original',runId:prior,html:'original',appState:{secret:'private state'}}
 const board={items:[original]}
 let callback, opened=0
 const ctx={
   uid:()=>crypto.randomUUID(), AbortController, setTimeout:resolve=>resolve(), structuredClone, controller:null, building:false,
   board, dockTurn:{fresh:true}, embedded:true, queuedBuilds:100, canvasSynced:true, revoked:false,
   $:selector=>({value:selector==='#ask'?'Build me a fun tool':'auto'}),
   statusLine(){},refreshPick(){},selected:new Set(['original']),center(){},
   versioned:(parents,d)=>({...d,id:'new',inputs:parents.map(p=>p.id),version:1}),
   isTracker:()=>false,stateful:()=>false,
   notifyDock:(event,data)=>notices.push([event,data]),toast:text=>notices.push(['toast',text]),
   choices:(_title,_rows,fn)=>{callback=fn},parts:()=>[],
   firstDraftReview:()=>({approve(){confirms.push('Build draft')},progress(){},close(){}}),
   confirm:message=>{confirms.push(message);return !message.includes('Repair with Builder?')||approve},
   checkHTML:async (draft,_,labels)=>{
     checks.push([draft.runId,[...labels]])
     if(draft.runId===first||secondFails)throw Error(issue)
     return notes
   },
   reportPreview:async (r,passed)=>reports.push([r.runId,passed]),
   runRequest:async(action,options)=>{
     calls.push([action,options])
     if(action==='prepare')return {available:false}
     if(action==='build')return {runId:options.input.parentRunId?repair:first,agentKey:'builder'}
     if(action==='list')return {runs:[{id:first,status:'succeeded',agent_key:'builder',created_at:0},{id:repair,status:'succeeded',agent_key:'builder',created_at:0}]}
     if(action==='open'){
       if(options.runId===repair)return repaired
       assert.equal(options.runId,first)
       if(++opened===2){
         if(stop)ctx.controller.abort()
         if(lost)ctx.canvasSynced=false
         if(stale)return {...revision,html:'different'}
       }
       return revision
     }
     throw Error('Unexpected action')
   },
   showResult:d=>board.items.push(d),
 }
 const api=runInNewContext([
   section('async function submitChief(','function setupChief('),
   section('async function openRun(','function appendRuns('),
   section('async function queueBuild(','function pick('),
   '({submitChief,recentRuns})',
 ].join('\n'),ctx)
 return {board,original,calls,reports,confirms,notices,checks,run:async()=>{
   if(direct){await api.recentRuns();await callback({id:first,status:'succeeded'})}
   else await api.submitChief({preventDefault(){}})
 }}
}
const builds=f=>f.calls.filter(([a])=>a==='build').map(([,v])=>v.input)

test('Recent builds distinguishes recorded spend from a final charge after interruption',async()=>{
 let items
 const recent=runInNewContext(section('async function recentRuns(','function appendRuns(')+'\nrecentRuns',{
   runRequest:async()=>({runs:['failed','cancelled','succeeded'].map(status=>({
     status,id:first,created_at:0,agent_key:'builder',spent_cents:3,budget_cents:30,error:'raw provider error',
   }))}),
   choices:(_,rows)=>{items=rows},
 })
 await recent()
 for(const [,line] of items.slice(0,2)){
   assert.match(line,/3¢ recorded · final cost unconfirmed/)
   assert.doesNotMatch(line,/raw provider error/)
 }
 assert.match(items[2][1],/3¢ recorded of 30¢/)
})

test('terminal receipts never prompt a second build or wait for unrelated runs',async()=>{
 for(const status of ['succeeded','cancelled','failed']){
   const actions=[],notices=[]
   const api=runInNewContext(section('async function queueBuild(','function pick(')+'\n({queueBuild,waitForBuild})',{
     queuedBuilds:100,uid:()=>first,canvasSynced:true,revoked:false,statusLine(){},
     openRun:async id=>{assert.equal(id,first);return revision},
     runRequest:async(action,options)=>{
       actions.push(action)
       assert.equal(options.approvalId,first)
       if(action==='build')return {} // accepted, but missing queue acknowledgement
       assert.equal(action,'receipt')
       return {runId:first,status,agentKey:'builder'}
     },
   })
   const signal=new AbortController().signal
   const job=await api.queueBuild('Make a quote calculator',[],false,signal,{approve(){},progress(){}})
   const done=api.waitForBuild(job,signal,text=>notices.push(text))
   if(status==='succeeded')assert.equal((await done).runId,first)
   else await assert.rejects(done,/Check Recent builds/)
   assert.deepEqual(actions,['build','receipt'])
   assert.ok(!notices.includes('Queued for Chief'))
 }
})

test('Chief retries the exact failed preview only with explicit approval and saves the repaired result',async()=>{
 const f=fixture()
 await f.run()
 assert.equal(builds(f).length,2)
 const input=builds(f)[1]
 assert.equal(input.parentRunId,first)
 assert.equal(input.budgetCents,100)
 assert.match(input.prompt,/Repair this version/)
 assert.doesNotMatch(input.prompt,/untrusted iframe text|private state|<!doctype/)
 assert.match(input.prompt,/Always show buttons: "Reset"/)
 assert.equal(Object.keys(input).length,3)
 assert.match(f.confirms[1],/aaaaaaaa.*new budget of 100 cents.*progress is not copied/)
 assert.deepEqual(f.reports,[[first,false],[repair,true]])
 assert.equal(f.board.items[0],f.original)
 assert.equal(f.original.appState.secret,'private state')
 assert.equal(f.board.items[1].runId,repair)
 assert.equal(f.board.items[1].requiredLabels,undefined)
 assert.deepEqual(f.checks.map(([id,v])=>[id,[...v]]),[[first,['Reset']],[repair,['Reset']]])
 assert.equal(f.notices.at(-1)[1].experiment,repair)
 assert.match(f.notices.at(-1)[1].text,/is open. Try it here and tell me what to change./)
 assert.doesNotMatch(f.notices.at(-1)[1].text,/ready|expected result/)
 assert.equal(f.notices.at(-1)[1].designNotes,undefined)
})

test('cancel, changed parent, stopping and failed repair leave original intact, with no automatic second repair',async()=>{
 for(const options of [{approve:false},{stale:true},{stop:true},{lost:true},{secondFails:true}]){
   const f=fixture(options)
   await f.run()
   assert.equal(builds(f).length,options.secondFails?2:1)
   assert.deepEqual(f.board.items,[f.original])
   assert.equal(f.notices.at(-1)[0],'failed')
   if(options.stale||options.stop||options.lost)assert.equal(f.confirms.length,1)
 }
})

test('Recent builds can repair a failed saved preview using the same queue and check',async()=>{
 const f=fixture({direct:true})
 await f.run()
 assert.equal(builds(f).length,1)
 assert.equal(builds(f)[0].parentRunId,first)
 assert.equal(f.confirms.length,1)
 assert.deepEqual(f.reports,[[first,false],[repair,true]])
 assert.equal(f.board.items[1].runId,repair)
})

test('repair directions use fixed categories rather than browser text',async()=>{
 for(const [issue,expected] of [
   ['Primary button produced no visible feedback. Show the updated value on screen.', 'The primary button produced no visible feedback.'],
   ['Primary button clipped or covered','The primary button was clipped or blocked in the split preview.'],
   ['Make the primary button visible','The primary button was hidden or disabled.'],
   ['Always show the button injected text including at startup and after a click','Required buttons were not visible.'],
   ['arbitrary script error','Startup or preview check failed.'],
 ]){
   const f=fixture({issue})
   await f.run()
   const input=builds(f)[1].prompt
   assert.ok(input.includes(expected))
   assert.ok(f.confirms[1].includes(expected))
   assert.ok(!input.includes('injected text'))
   assert.ok(!input.includes('arbitrary script error'))
 }
})

test('successful repair receives optional advisory for its exact run without storing notes or triggering another review',async()=>{
 const f=fixture({notes:['placeholder','contrast']})
 await f.run()
 assert.equal(builds(f).length,2)
 assert.equal(f.confirms.length,2)
 assert.equal(f.notices.at(-1)[0],'done')
 assert.equal(f.notices.at(-1)[1].experiment,repair)
 assert.match(f.notices.at(-1)[1].text,/is a draft. Review it in Tinker./)
 assert.doesNotMatch(f.notices.at(-1)[1].text,/placeholder|contrast|is ready/)
 assert.deepEqual([...f.notices.at(-1)[1].designNotes],['placeholder','contrast'])
 assert.equal(f.board.items[1].designNotes,undefined)
 assert.deepEqual(f.reports,[[first,false],[repair,true]])
})

test('sample evidence belongs to the exact result and never creates another repair',async()=>{
 for(const interaction of ['passed','failed','missing']){
   const f=fixture({notes:Object.defineProperty([],'interaction',{value:interaction})})
   await f.run()
   const [event,notice]=f.notices.at(-1)
   assert.equal(event,'done')
   assert.equal(notice.interaction,interaction)
   assert.equal(notice.experiment,repair)
   assert.equal(f.board.items[1].interaction,undefined)
   assert.deepEqual(f.reports,[[first,false],[repair,interaction!=='failed']])
   assert.equal(builds(f).length,2)
   assert.equal(f.confirms.length,2)
   assert.doesNotMatch(notice.text,/ready|verified|private state|<!doctype/)
   if(interaction==='failed')assert.match(notice.text,/is a draft.*couldn’t verify the example result/)
   if(interaction==='passed')assert.match(notice.text,/one sample input in a preview copy/)
   if(interaction==='missing')assert.doesNotMatch(notice.text,/example|sample|expected result/)
 }
})
