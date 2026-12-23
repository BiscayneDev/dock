import {test} from "node:test"
import assert from "node:assert/strict"
import {matchRuns,compareRuns} from "../lib/beacon-trends.ts"
import {dashboard} from "../lib/beacon-dashboard.ts"

const row=(i,override={})=>({id:String(i),agent:"chief",surface:"Chat",cohort:1,task:"Lookup",
  status:"succeeded",at:new Date(1000*i).toISOString(),keys:[],usd:.01,useful:null,clean:true,...override})
const ids=pairs=>pairs.map(pair=>pair.map(r=>r.id))
test("Separate project/task cohorts, agents and workflows, deduplicate, skip cancellations and odd middle",()=>{
 const input=[row(1),row(3),row(2),row(3),row(4,{agent:"builder"}),row(5,{cohort:2}),row(6,{surface:"Work"}),row(7,{status:"cancelled"})]
 assert.deepEqual(ids(matchRuns(input)),[["1","3"]])
 assert.deepEqual(ids(matchRuns(input.reverse())),[["1","3"]])
})
test("Guidance requires a preceding unguided control without reuse or future leakage",()=>{
 const input=[row(1),row(2,{keys:["Tool/test"]}),row(3),row(4,{keys:["Tool/test"]})]
 assert.deepEqual(ids(matchRuns(input,"Tool/test")),[["1","4"]])
 assert.deepEqual(matchRuns(input,"Tool/other"),[])
 assert.deepEqual(matchRuns(input.slice(1),"*"),[])
})
test("Missing prices and failed runs cannot make work look cheaper",()=>{
 const x=compareRuns([[row(1),row(2,{usd:0,status:"failed",clean:false})],[row(3),row(4,{usd:null})]])
 assert.equal(x.cost,null)
 assert.equal(x.quality,null)
 assert.equal(x.reliability.later,.5)
 assert.equal(x.improving,false)
})
test("Declining price and improving automatic checks must clear both paired intervals on the same sample",()=>{
 const pairs=Array.from({length:10},(_,i)=>[row(i,{auto:"fail",check:"Preview"}),row(i+10,{usd:.005,auto:"pass",check:"Preview"})])
 const x=compareRuns(pairs)
 assert.ok(x.improving)
 assert.deepEqual(x,compareRuns(pairs))
 assert.equal(compareRuns(pairs.slice(0,7)).improving,false)
 assert.equal(compareRuns(pairs.map(([a,b])=>[a,{...b,auto:"fail"}])).improving,false)
 assert.equal(compareRuns([...pairs.map(([a,b])=>[a,{...b,auto:"unknown"}]),...pairs.map(([a,b])=>[a,{...b,usd:null}])]).improving,false)
})
test("Loft projection validates shared reviews, keeps notes out of reports, excludes estimates and counts repairs",()=>{
 const review={revision:1,output_hash:"a".repeat(64),lesson:"Check the details",rating:"useful"}
 const r={...row(1),at_time:row(1).at,surface:"Tinker",review,events:Array(2).fill({kind:"model_call",data:{role:"builder",estimated:true,costCents:7}})}
 const report=dashboard([r,{...r,id:"2",review:null},{...r,id:"3",review:{...review,lesson:"a@example.com"}}],"ws","owner")
 assert.deepEqual(report.observations.map(x=>x.useful),[true,null,null])
 assert.equal(report.observations[0].usd,null)
 assert.equal(report.observations[0].clean,false)
 assert.equal(JSON.stringify(report).includes(review.lesson),false)
 assert.equal(JSON.stringify(report).includes(review.output_hash),false)
})
