import {test} from "node:test"
import assert from "node:assert/strict"
import {composeHomeBrief} from "../lib/home-crew.ts"
import {actionDocument} from "../lib/tinker/actions.ts"
import {checkedDocument} from "../lib/tinker/validate.ts"
import {readFileSync} from "node:fs"

test("home stages a proposal for the chosen project and never approves it",()=>{
  const id="12345678-1234-4234-a234-123456789abc"
  assert.deepEqual(composeHomeBrief({id:"dock:"+id,name:"Dock"}," Test login "),{
    action:"compose",goal:"Dock — Test login",budgetCents:40,projectId:id
  })
  assert.deepEqual(composeHomeBrief({name:"org/repo",id:"gh:123"},"Check PRs"),{
    action:"compose",goal:"org/repo — Check PRs",budgetCents:40,projectId:null
  })
  assert.equal(composeHomeBrief(undefined,"  "),null)
  assert.equal(composeHomeBrief({name:"org/repo"},"x".repeat(280)),null)
  assert.equal(composeHomeBrief(undefined,"x".repeat(280)).goal.length,280)
})
test("standard launch goes Home while explicit project and brief links keep Work",()=>{
  const s=readFileSync("desktop/main.swift","utf8")
  assert.match(s,/projectID == nil && briefID == nil \? homeURL : onlineURL/)
  assert.match(s,/appendingPathComponent\("home"\)/)
  assert.equal(checkedDocument(actionDocument),actionDocument)
})

import {runInNewContext} from "node:vm"
function homeFrame(){
  const ids=new Map(),parent={postMessage:m=>messages.push(m)},messages=[]
  const element=()=>({value:"",style:{setProperty(){}},classList:{add(){}},children:[],append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},setAttribute(){}})
  for(const [,id] of actionDocument.matchAll(/id="([\w-]+)"/g))ids.set(id,element())
  ids.get("filter").value="All actions"
  ids.get("project").add=()=>{}
  const document={body:element(),getElementById:id=>ids.get(id),createElement:element}
  let receive
  const script=actionDocument.split("<script>")[1].split("</script>")[0]
  runInNewContext(script,{document,parent,window:{addEventListener:(name,handler)=>{if(name==="message")receive=handler}},Option:class{}})
  const send=data=>receive({source:parent,data})
  send({action:"home-ready",editable:true,revision:4})
  return {ids,send,messages}
}
test("Home boots, loads tracker rows and opens a crew draft without submitting it",()=>{
  const {ids,send,messages}=homeFrame()
  send({action:"tracker-load",state:JSON.stringify([{project:"org/repo",action:"Check release",rank:1,status:"Open"}])})
  send({action:"weekly-data",overview:{attention:[],crew:[]}})
  assert.equal(ids.get("rows").children.length,1)
  assert.equal(messages.length,0)
  ids.get("project").value="org/repo"
  ids.get("start").onclick()
  assert.equal(messages[0].action,"home-crew")
  assert.equal(messages[0].project,"org/repo")
})

import {crewUpdate} from "../lib/home-crew.ts"
test("A tool attempt is not proof that a draft exists",()=>{
  const steps=["github_read_file","propose_github_pr"]
  assert.match(crewUpdate("running",{steps}),/preparing/)
  assert.match(crewUpdate("failed",{steps}),/stopped/)
  assert.match(crewUpdate("running",{steps,decision:"pending"}),/ready/)
  assert.doesNotMatch(crewUpdate("succeeded",{steps}),/ready/)
})

test("Home prioritizes approvals and failures, without manufacturing an all-clear",()=>{
  const {ids,send,messages}=homeFrame()
  send({action:"tracker-load",state:JSON.stringify([{project:"Launch",action:"Audit",due:"2020-01-01",status:"Open"}])})
  const crew=["succeeded","queued","awaiting_approval","running","failed"].map(status=>({
    name:"Builder",status,task:status,at:new Date().toISOString(),
  }))
  const overview={attention:[{id:"target",title:"Review launch",label:"Approval"}],crew}
  send({action:"weekly-data",overview})
  const content=n=>[n.textContent,...n.children.map(content)].join(" ")
  const first=ids.get("decisions").children[0]
  assert.match(content(first),/Review launch/)
  assert.match(content(ids.get("crew").children[0]),/Failed/)
  assert.equal(ids.get("active").textContent,"1 running")
  first.onclick()
  assert.equal(messages.length,1)
  assert.equal(messages[0].decision,"target")
  assert.equal(messages[0].action,"weekly-inbox")
  send({action:"weekly-data",overview:{crew:[crew[1]],attention:[]}})
  assert.equal(ids.get("active").textContent,"Work pending")
  send({action:"weekly-data",overview:{crew:[],attention:[],crewPartial:true,partial:true}})
  assert.equal(ids.get("pending").textContent,"—")
  assert.equal(ids.get("active").textContent,"Unavailable")
  assert.doesNotMatch(content(ids.get("crew")),/No crew runs/)
})
