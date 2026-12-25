import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { turnKey } from "../lib/chief-turn.ts"
import { draftKey, readDraft, saveDraft, acceptedTurn, stationKey } from "../lib/device-draft.ts"

const scope = {mode:"hosted",workspaceId:"workspace",userId:"founder",projectId:"partners",conversationId:"thread",agent:"vic"}
function storage(){
  const rows = new Map()
  return {getItem:key=>rows.get(key)??null, setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)}
}

test("composer and working copies bind the exact viewer, source, mode and project",async()=>{
  const store=storage(), key=draftKey(scope,"composer")
  const text="An unsent reply"
  saveDraft(key,undefined,{text},store)
  assert.equal(readDraft(key,store).text,text)
  for (const field of Object.keys(scope)) {
    const other=draftKey({...scope,[field]:"different"},"composer")
    assert.ok(!readDraft(other,store),field)
  }
  for(const kind of ["home","pending"]) assert.equal(readDraft(draftKey(scope,kind),store),null)
  const station=await stationKey(scope,"m1","From the original")
  assert.ok(!station.includes("From the original"))
  saveDraft(station,undefined,{text:"Edited"},store)
  assert.equal(readDraft(await stationKey(scope,"m1","From the original"),store).text,"Edited")
  assert.equal(readDraft(await stationKey(scope,"m1","Changed"),store),null)
  assert.equal(readDraft(await stationKey(scope,"m2","From the original"),store),null)
  assert.equal(readDraft(await stationKey({...scope,projectId:null},"m1","From the original"),store),null)
})

test("acknowledging the exact accepted revision leaves a newer identical draft unsent",async()=>{
  const store=storage(), key=draftKey(scope,"composer"), pending=draftKey(scope,"pending")
  const clientId=randomUUID(), text="Please draft an unsent partner reply"
  const first=saveDraft(key,undefined,{text},store)
  const send=saveDraft(pending,undefined,{text,clientId},store)
  saveDraft(key,first.revision,null,store)
  const newer=saveDraft(key,undefined,{text},store)
  const id=turnKey("request",scope.workspaceId,scope.userId,scope.conversationId,clientId)
  const metadata={agent:scope.agent,turnOwner:scope.userId,projectId:scope.projectId}
  const row={role:"user",id,metadata}
  assert.equal(await acceptedTurn(scope,clientId,[]),false)
  assert.equal(await acceptedTurn(scope,randomUUID(),[row]),false)
  assert.equal(await acceptedTurn(scope,clientId,[{...row,id:clientId}]),false)
  assert.equal(await acceptedTurn(scope,clientId,[{...row,role:"assistant"}]),false)
  for(const field of Object.keys(scope)) assert.equal(await acceptedTurn({...scope,[field]:"other"},clientId,[row]),false)
  for(const field of Object.keys(metadata)) assert.equal(await acceptedTurn(scope,clientId,[{...row,metadata:{...metadata,[field]:"other"}}]),false)
  assert.equal(await acceptedTurn(scope,clientId,[row]),true)
  assert.equal(saveDraft(pending,send.revision,null,store),null)
  assert.equal(readDraft(pending,store),null)
  assert.deepEqual(readDraft(key,store),newer)
})

test("stale edits and repeated restores cannot overwrite a newer tab revision",()=>{
  const key=draftKey(scope,"pending"),store=storage()
  const first=saveDraft(key,undefined,{text:"first"},store)
  assert.equal(saveDraft(key,first.revision,null,store),null)
  const next=saveDraft(key,undefined,{text:"new"},store)
  assert.equal(saveDraft(key,first.revision,null,store),"conflict")
  assert.equal(saveDraft(key,first.revision,{text:"old"},store),"conflict")
  assert.deepEqual(readDraft(key,store),next)
})

test("device persistence is limited to plain text and a reattach hint",()=>{
  const key=draftKey(scope,"composer"),store=storage()
  saveDraft(key,undefined,{text:"Question",reattach:true,files:[{name:"private.txt",content:"secret"}]},store)
  assert.doesNotMatch(store.getItem(key),/private|secret/)
  assert.equal(readDraft(key,store).reattach,true)
  const other=draftKey({...scope,userId:"different"},"composer")
  store.setItem(other,store.getItem(key))
  assert.equal(readDraft(other,store),undefined)
  assert.equal(saveDraft(other,undefined,{text:"blocked"},store),"failed")
  assert.equal(saveDraft(key,undefined,{text:"blocked"},{getItem(){throw Error("denied")}}),"failed")
  assert.equal(saveDraft(key,undefined,{text:"blocked"},{getItem:()=>null,setItem(){throw Error("quota")}}),"failed")
})
