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
