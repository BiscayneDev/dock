import test from 'node:test'
import assert from 'node:assert/strict'
import { withPending } from '../lib/inbox-pending.ts'

test('older pending rows survive a full activity window without duplicate IDs', async () => {
  const recent = Array.from({length:100},(_,id)=>({id:String(id),status:'done'}))
  let calls=0
  const result=await withPending(recent,100,async()=>{
    calls++
    return [{id:'1',status:'pending'},{id:'older',status:'pending'}]
  })
  assert.equal(calls,1)
  assert.equal(result.rows.length,101)
  assert.equal(result.rows.find(r=>r.id==='1').status,'pending')
  assert.equal(result.rows.at(-1).id,'older')
  assert.equal(result.complete,true)
})
test('small queues need no extra call; failures and capped scans cannot signal clear',async()=>{
  const recent=[{id:'a'}]
  const fail=async()=>{throw new Error('offline')}
  assert.equal((await withPending(recent,2,fail)).complete,true)
  assert.deepEqual(await withPending(recent,1,fail),{rows:recent,complete:false})
  assert.equal((await withPending(recent,1,async()=>recent)).complete,false)
})
