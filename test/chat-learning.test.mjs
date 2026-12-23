import { test } from "node:test"
import assert from "node:assert/strict"
import { handleLearning } from "../lib/run-learning.ts"

const origin = "https://dock.example"
const path = origin + "/api/messages/reply/learning"
const ctx = { userId:"owner", workspaceId:"team", role:"owner" }
const review = { revision:1, rating:"change", lesson:"Cite each source.", share:true, outputHash:"a".repeat(64) }
const scope = { p_workspace_id:"team", p_message_id:"reply" }
const save = (body, rpc, site = origin) => handleLearning(new Request(path, {
  method:"POST", headers:{ origin:site, "Content-Type":"application/json" }, body:JSON.stringify(body),
}), { ...ctx, supabase:{rpc} }, "reply", "chat")

test("chat feedback requires an owner and uses message IDs, never run RPCs", async () => {
  for (const role of ["admin","member",undefined]) {
    const denied = await handleLearning(new Request(path), { ...ctx, role }, "reply", "chat")
    assert.equal(denied.status,403)
  }
  const response = await handleLearning(new Request(path), { ...ctx, supabase:{rpc:async (name,args) => {
    assert.equal(name,"read_chat_learning")
    assert.deepEqual(args,scope)
    return { data:review }
  }} }, "reply", "chat")
  assert.match(response.headers.get("cache-control"),/no-store/)
  assert.deepEqual(await response.json(),review)
})

test("chat feedback checks origin, request shape, notes, revision and the output fingerprint", async () => {
  assert.equal((await save(review,undefined,"https://elsewhere.example")).status,403)
  assert.equal((await save({...review,content:"reply text"})).status,400)
  assert.equal((await save({...review,lesson:"Email sam@example.test"})).status,422)
  assert.equal((await save({...review,outputHash:"wrong"})).status,422)
  const conflict = await save(review, async (name,args) => {
    assert.equal(name,"review_chat_learning")
    assert.deepEqual(args,{...scope,p_revision:1,p_rating:"change",p_lesson:review.lesson,p_share:true,p_output_hash:review.outputHash})
    return { error:{code:"40001"} }
  })
  assert.equal(conflict.status,409)
})

test("chat withdrawals clear consent, notes and output fingerprints", async () => {
  const withdrawal = {...review,rating:"withdraw",lesson:null,share:false}
  const result = await save(withdrawal,async (name,args) => {
    assert.equal(name,"review_chat_learning")
    assert.deepEqual(args,{...scope,p_revision:1,p_rating:"withdraw",p_lesson:null,p_share:false,p_output_hash:null})
    return {data:{revision:2,rating:"withdraw",lesson:null,share:false}}
  })
  assert.equal(result.status,200)
  assert.equal((await result.json()).revision,2)
})

test("Loft projection suppresses stale chat feedback and private notes", async () => {
  const read = async data => {
    const response = await handleLearning(new Request(path + "?view=loft"), {
      ...ctx, supabase:{rpc:async () => ({data})},
    }, "reply", "chat")
    return (await response.json()).event
  }
  assert.equal(await read({...review,stale:true}),null)
  const hidden = await read({...review,stale:false,share:false})
  assert.equal(hidden.rating,"withdraw")
  assert.equal(hidden.lesson,undefined)
  const shared = await read({...review,stale:false})
  assert.equal(shared.training,false)
  assert.equal(shared.run,"reply")
  assert.equal(shared.lesson,review.lesson)
})
