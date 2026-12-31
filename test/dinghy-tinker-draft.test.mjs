import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { dinghyDraftId, dinghyDraftInput, stageDinghyDraft } from '../lib/tinker/dinghy-draft.ts'
import { isUuid } from "../lib/mcp-protocol.ts"
import { authenticateConnectorToken, hashConnectorSecret } from '../lib/connector-rules.ts'

const owner='4a012920-2730-43be-b6ae-3191db2afbb1'
const workspace='2da321f1-884a-45ec-ae2f-c433ae466122'
const connection='ad81bc55-d53c-4af3-a1f2-295fe6a7b4f0'
const client_message_id='afe732'+'1'.repeat(26)
const message='Spin up an idea for folding lanterns'
const body={message, client_message_id}
const flags={DOCK_TINKER_QUEUE:'1',DOCK_TINKER_WORKSPACE:workspace}
const secret='test-connector-secret-01234'
const row={id:connection,workspace_id:workspace,owner_id:owner,link_ref:'fixture',token_salt:'salt',token_hash:hashConnectorSecret('salt',secret),revoked_at:null}
const token='dockcon.'+connection+'.'+secret
const auth=authenticateConnectorToken(token,row)
assert.ok(auth.ok)

function fixture(){
 const state={dock_connections:[structuredClone(row)],workspaces:[{id:workspace,owner_id:owner}],agents:[
   {workspace_id:workspace,runtime_agent:'chief',display_name:'Chief',kind:'chief_of_staff'},
   {workspace_id:workspace,runtime_agent:'builder',display_name:'Builder',kind:'specialist'},
 ],conversations:[],tinker_boards:[]}
 const writes=[]
 let boardFails=false, revokeOnThread=false, revokeOnBoard=false
 const db={from(table){
   assert.ok(Object.hasOwn(state,table),'Unexpected table '+table)
   const filters={}
   const matching=()=>state[table].filter(r=>Object.entries(filters).every(([k,v])=>r[k]===v))
   return {select(){return this},eq(k,v){filters[k]=v;return this},match(obj){Object.assign(filters,obj);return this},
     then(resolve){resolve({data:matching()})},
     maybeSingle:async()=>({data:matching()[0]??null}),
     insert:async value=>{
       assert.ok(['conversations','tinker_boards'].includes(table))
       if(table==='tinker_boards'&&boardFails)return {error:{code:'test'}}
       const key=table==='conversations'?'id':'conversation_id'
       if(state[table].some(r=>r[key]===value[key]))return {error:{code:'23505'}}
       state[table].push(structuredClone(value));writes.push([table,structuredClone(value)])
       if ((table==="conversations"&&revokeOnThread)||(table==="tinker_boards"&&revokeOnBoard))state.dock_connections[0].revoked_at="2026-12-31T00:00:00Z"
       return {error:null}
     }}
 }}
 const invoke=(input=body,selectedFlags=flags,caller=auth)=>stageDinghyDraft(db,caller,input,selectedFlags)
 // Exercise the real HTTP handler with bearer verification and mocked DB boundaries.
 const src=readFileSync(new URL('../app/api/connector/tinker-drafts/route.ts',import.meta.url),'utf8')
 const {outputText}=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
 const exports={}
 runInNewContext(outputText,{exports,require:()=>({adminClient:()=>db,stageDinghyDraft,
   authenticateConnector:async request=>authenticateConnectorToken(request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1],row)}),
   Response,Buffer,process:{env:flags}})
 const post=(input=body,bearer='Bearer '+token)=>exports.POST(new Request('https://dock.invalid/api/connector/tinker-drafts',{
   method:'POST',headers:{authorization:bearer},body:JSON.stringify(input),
 }))
 return {state,writes,post,invoke,failBoard:()=>{boardFails=true}, revokeAfterThread:()=>{revokeOnThread=true},revokeAfterBoard:()=>{revokeOnBoard=true}}
}

test('real connector route stores prompt only on private board; retry returns the same draft',async()=>{
 const f=fixture()
 const response=await f.post()
 assert.equal(response.status,201)
 assert.match(response.headers.get('cache-control'),/no-store/)
 const expected={conversation_id:dinghyDraftId(auth,client_message_id),status:'draft'}
 assert.deepEqual(await response.json(),expected)
 assert.ok(isUuid(expected.conversation_id))
 assert.deepEqual(f.writes.map(([table])=>table),['conversations','tinker_boards'])
 assert.doesNotMatch(JSON.stringify(f.state.conversations),/folding lanterns/)
 assert.deepEqual(f.state.tinker_boards[0],{conversation_id:expected.conversation_id,workspace_id:workspace,owner_id:owner,revision:1,snapshot:{items:[],lines:[],dinghyDraft:{prompt:message}}})
 const replay=await f.post()
 assert.equal(replay.status,200)
 assert.deepEqual(await replay.json(),expected)
 assert.equal((await f.post({...body,message:'Different valid brief'})).status,409)
 assert.equal(f.writes.length,2)
 // Consumed or removed prompt must not be resurrected by a connector retry.
 delete f.state.tinker_boards[0].snapshot.dinghyDraft
 assert.equal((await f.post()).status,409)
 assert.equal(f.writes.length,2)
})

test('validates exact schema, connector bearer, owner, workspace flag, roster and bound IDs',async()=>{
 const f=fixture()
 for(const malformed of [null,[],{}, {...body,agent:'other'}, {...body,message:'  x  '}, {...body,message:'a'.repeat(1401)}, {...body,client_message_id:'A'.repeat(32)}]) {
   assert.equal(dinghyDraftInput(malformed),null)
   assert.equal((await f.post(malformed)).status,400)
 }
 assert.equal((await f.post(body,'')).status,401)
 assert.equal((await f.post(body,'Bearer invalid')).status,401)
 assert.equal((await f.invoke(body,{DOCK_TINKER_QUEUE:'0',DOCK_TINKER_WORKSPACE:workspace})).status,403)
 assert.equal((await f.invoke(body,{...flags,DOCK_TINKER_WORKSPACE:'other'})).status,403)
 f.state.workspaces[0].owner_id='replacement'
 assert.equal((await f.post()).status,403)
 f.state.workspaces[0].owner_id=owner
 f.state.agents.pop()
 assert.equal((await f.post()).status,409)
 assert.equal(f.writes.length,0)
 for(const field of ['workspaceId','ownerId','connectionId']){
   assert.notEqual(dinghyDraftId({...auth,[field]:'other'},client_message_id),dinghyDraftId(auth,client_message_id))
 }
})

test('partial create or collision fails closed; never replaces an existing conversation or board',async()=>{
 const f=fixture()
 f.failBoard()
 assert.equal((await f.post()).status,503)
 assert.equal((await f.post()).status,409)
 assert.equal(f.writes.length,1)
 const collision=fixture()
 collision.state.conversations.push({id:dinghyDraftId(auth,client_message_id),title:'Existing thread',owner_id:owner,workspace_id:workspace})
 assert.equal((await collision.post()).status,409)
 assert.equal(collision.writes.length,0)
})

test('proxy only exempts the exact bearer route, not its descendants',()=>{
 const source=readFileSync(new URL('../proxy.ts',import.meta.url),'utf8')
 const patterns=runInNewContext(source.slice(source.indexOf('const CONNECTOR_BEARER_PATTERNS'),source.indexOf('// MCP & agent identity'))+'\nCONNECTOR_BEARER_PATTERNS')
 assert.ok(patterns.some(re=>re.test('/api/connector/tinker-drafts')))
 assert.ok(!patterns.some(re=>re.test('/api/connector/tinker-drafts/extra')))
 assert.ok(!patterns.some(re=>re.test('/api/connector/setup')))
})

test('connection remains scoped and nonrevoked at each boundary including replay',async()=>{
 const f=fixture()
 for(const [field,newValue] of [['owner_id','other'],['workspace_id','other'],['link_ref','other'],['revoked_at','2026-12-31T00:00:00Z']]){
   const old=f.state.dock_connections[0][field]
   f.state.dock_connections[0][field]=newValue
   assert.equal((await f.post()).status,403)
   f.state.dock_connections[0][field]=old
 }
 assert.equal(f.writes.length,0)
 assert.equal((await f.post()).status,201)
 f.state.dock_connections[0].revoked_at="2026-12-31T00:00:00Z"
 assert.equal((await f.post()).status,403)
 assert.equal(f.writes.length,2)
 const during=fixture()
 during.revokeAfterThread()
 assert.equal((await during.post()).status,403)
 assert.deepEqual(during.writes.map(([table])=>table),['conversations'])
 const after=fixture()
 after.revokeAfterBoard()
 assert.equal((await after.post()).status,403)
 assert.equal((await after.post()).status,403)
 assert.equal(after.writes.length,2)
})
