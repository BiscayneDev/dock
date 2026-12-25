import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext,Script} from 'node:vm'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import {validBoard} from '../lib/tinker/board.ts'
import {syncCanvas} from '../app/tinker/sync.mjs'
import * as auth from '../lib/tinker/agency-auth.ts'
import {randomBytes} from 'node:crypto'

const note={kind:"note",name:"Thought",text:"First",id:"12345678-1234-1234-1234-123456789abc",left:4,top:7,angle:-2,w:210,version:1}
test('reject unsafe links, repeated IDs and invalid geometry',()=>{
  assert.ok(validBoard({items:[note],lines:['M0 1 L2 3']}))
  for(const items of [[note,note],[{...note,w:-3}],[{...note,release:{url:"javascript:alert(1)"}}]]){
    assert.equal(validBoard({items,lines:[]}),false)
  }
})
test('assembled inline canvas parses',()=>{
  const code=readFileSync('app/tinker/canvas.html','utf8').replace('/*BOARD*/',()=>syncCanvas.toString())
  new Script(code.slice(code.indexOf('<script>')+8,code.lastIndexOf('</script>')))
})
test('two independent device caches restore notes and protect concurrent edits',async()=>{
  const scope='a'.repeat(64)
  let server={revision:0}
  const fetch=async(_,opts)=>{
    const req=JSON.parse(opts.body)
    assert.equal(req.scope,scope)
    if(req.action==='save'){
      if(req.revision!==server.revision)return new Response(null,{status:409})
      server={snapshot:req.snapshot,revision:server.revision+1}
    }
    return Response.json({scope,...(req.revision===server.revision?{revision:req.revision}:server)})
  }
  const settle=()=>new Promise(r=>setImmediate(r))
  function device(board){
    const cache=new Map(),events=[],timers=[]
    if(board.items.length)cache.set('tinker-05/'+scope+'/sync',JSON.stringify({revision:0,dirty:true,board}))
    const ctx={board:{items:[],lines:[]},fetch,AbortSignal,scope,revoked:false,canvasSynced:false,start(){ctx.visible=ctx.board.items[0]?.id},location:{search:'?thread=abc'},URLSearchParams,
      localStorage:{getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)},
      window:{addEventListener(){}},document:{hidden:false,addEventListener(){}},notifyDock:(_,v)=>events.push(v.text),
      setInterval:fn=>{ctx.poll=fn},setTimeout:fn=>timers.push(fn),clearTimeout(){},parts:()=>[],
      reading:()=>true,pickable:c=>c.kind==='html',center:c=>{ctx.visible=c.id},refreshPick(){},
      storage:true,selected:new Set(),undo:[],active:null,building:false,drag:null,D:{open:false},render(){},fit(){}}
    const edit=runInNewContext('('+syncCanvas.toString()+')(scope,start)',ctx)
    return {ctx,events,timers,edit}
  }
  const a=device({items:[{...note}],lines:[]})
  await settle()
  assert.equal(server.revision,1)
  const b=device({items:[],lines:[]})
  await settle()
  assert.equal(b.ctx.board.items[0].text,"First")
  assert.equal(b.ctx.visible,note.id)
  assert.equal(b.events.at(-1),"Synced")
  a.ctx.board.items[0].text='A'
  b.ctx.board.items[0].text='B'
  a.edit();b.edit()
  await a.timers.shift()()
  await b.timers.shift()()
  await b.timers.shift()()
  assert.equal(b.events.at(-1),'Resolve changes')
  assert.equal(server.snapshot.items[0].text,'A')
  assert.equal(b.ctx.board.items[0].text,'B')
})
test('rotated credentials are durable before identity verification and revoked grants stop retrying',async()=>{
  const source=readFileSync('lib/tinker/agency-store.ts','utf8')
  const key=randomBytes(32).toString('base64'),objects=new Map(),calls=[]
  const storage={
    upload:async(k,v)=>{objects.set(k,v);return {}},
    download:async k=>({data:new Blob([objects.get(k)])})
  }
  const deps={...auth,adminClient:()=>({storage:{from:()=>storage}}),
    exchange:async()=>{calls.push('rotate');return {access:'a',refresh:'new',expires:Date.now()+3600000,renewedAt:Date.now()}},
    verifyIdentity:async()=>{assert.equal((await store.load('login')).refresh,'new');calls.push('verify')}}
  const exports={}
  runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports,require:()=>deps,Buffer})
  const store=exports.publisherStore({workspaceId:'w',userId:'u'},key,'h')
  const login=await store.validate({refresh:'old',expires:0},true)
  await store.validate(login,true)
  assert.deepEqual(calls,['rotate','verify','verify'])
  deps.exchange=async()=>{throw new auth.ReconnectRequired()}
  await assert.rejects(store.validate({refresh:'expired',expires:0}),auth.ReconnectRequired)
  assert.deepEqual(await store.load('login'),{reconnect:true})
})

test('the artifact reader shows one version without reloading or rewriting saved content',()=>{
  const code=readFileSync('app/tinker/canvas.html','utf8')
  const items=[1,2].map(version=>({...note,kind:'html',version,id:'version'+version,html:'private'}))
  const before=structuredClone(items),visible=new Set()
  const nodes=items.map(({id})=>({id,classList:{toggle:(_,on)=>on?visible.add(id):visible.delete(id)}}))
  const ctx={board:{items},world:{querySelectorAll:()=>nodes},reading:()=>true,isTracker:()=>false,notifyDock:(_,data)=>{ctx.state=data}}
  runInNewContext(code.slice(code.indexOf('function displayArtifact('),code.indexOf('function initDock(')),ctx)
  for(const item of items){
    ctx.displayArtifact(item)
    assert.deepEqual([...visible],[item.id])
    assert.equal(ctx.state.current,item.id)
    assert.ok(!JSON.stringify(ctx.state).includes('private'))
  }
  assert.deepEqual(items,before)
})
