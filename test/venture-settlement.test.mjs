import test from 'node:test'
import assert from 'node:assert/strict'
import {buildVenturePlaybook,emptyPlaybookState} from '../lib/venture-playbook.ts'
import {withSettlement} from '../lib/venture-settlement.ts'

const pb = buildVenturePlaybook({projectId:'p',name:'North',goal:'Sell',profile:{goal:'Sell'},
  savedState:{...emptyPlaybookState(),completedTaskIds:['first-revenue'],taskBriefIds:{'first-revenue':'brief'}},
  briefs:[{id:'brief',state:'succeeded',projectId:'p',goal:'Launch'}],readiness:{commerceReady:true}})
const run = (result, owner=true) => withSettlement({from(table){
  assert.equal(table,'workspace_revenue_events')
  const filters=[]
  return {select(fields){assert.equal(fields,'project_id');return this},eq(...args){filters.push(args);return this},
    gt(...args){filters.push(args);return this},limit(n){assert.equal(n,1);return this},async maybeSingle(){
      assert.deepEqual(filters,[['workspace_id','w'],['project_id','p'],['source','moonpay_commerce'],['asset','USDC'],['amount_micro_usdc',0]])
      return result
    }}
}},'w',pb,owner)
const sell = p => p.stages.find(s=>s.id==='sell')
test('approvals, linked work and connected commerce are not payment evidence',async()=>{
  const view=await run({data:null,error:null})
  assert.equal(sell(view).label,'Launch preparation')
  assert.match(sell(view).description,/No USDC settlement recorded/)
})
test('a venture settlement changes guidance, not task counts, and carries no payer details',async()=>{
  const view=await run({data:{project_id:'p',payer_address:'private-payer'},error:null})
  assert.match(sell(view).description,/USDC settlement recorded for this venture/)
  assert.equal(view.completedCount,pb.completedCount)
  assert.ok(!JSON.stringify(view).includes('private-payer'))
})
test('lookup failures and wrong projects do not imply either zero or successful payments',async()=>{
  for(const result of [{data:{project_id:'other'}},{data:null,error:{code:'offline'}}])
    assert.match(sell(await run(result)).description,/unavailable/)
  assert.match(sell(await withSettlement({from(){throw Error()}},'w',pb,true)).description,/unavailable/)
})
test('non-owner does not query or disclose payment status',async()=>{
  let calls=0
  assert.equal(await withSettlement({from(){calls++}},'w',pb,false),pb)
  assert.equal(calls,0)
})
