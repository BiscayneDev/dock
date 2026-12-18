import {test} from 'node:test'
import assert from 'node:assert/strict'
import {handleLearning} from '../lib/run-learning.ts'

const path = 'https://dock.example/api/runs/run/learning'
const ctx = {userId:'owner', workspaceId:'team', role:'owner'}
const review = {revision:1,rating:'useful',lesson:'Name the next shift lead.',share:true,outputHash:'a'.repeat(64)}
const read = data => handleLearning(new Request(path+'?view=loft'), {
  ...ctx, supabase:{rpc:async(name,args)=>{
    assert.equal(name,'read_run_learning')
    assert.deepEqual(args,{p_workspace_id:'team',p_run_id:'run'})
    return {data}
  }}
}, 'run')

test('only the workspace owner can access feedback', async()=>{
  for (const role of ['member','admin',undefined]) {
    assert.equal((await handleLearning(new Request(path),{...ctx,role,isOwner:true},'run')).status,403)
  }
})

test('Loft sees only current, approved and screened notes',async()=>{
  const response = await read({...review,stale:false})
  assert.match(response.headers.get('cache-control'),/no-store/)
  assert.deepEqual(await response.json(),{event:{
    workspace:'team',run:'run',version:1,training:false,rating:'useful',
    outputHash:review.outputHash,lesson:review.lesson,revision:1,
  }})
  assert.deepEqual(await (await read({...review,stale:true})).json(),{event:null})
  assert.equal((await read({...review,stale:false,lesson:'Email sam@example.test'})).status,422)
  assert.deepEqual(await (await read({...review,stale:false,share:false})).json(),{event:{
    workspace:'team',run:'run',version:1,training:false,rating:'withdraw',revision:1,
  }})
})

test('UUID spelling does not change the projected run', async () => {
  const run = 'cdabcdef-1234-4123-8192-abcdefffffff'
  const response = await handleLearning(new Request(path+'?view=loft'), {
    ...ctx, supabase:{rpc:async()=>({data:{...review, stale:false}})}
  }, run.toUpperCase())
  assert.equal((await response.json()).event.run, run)
})
