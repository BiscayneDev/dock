import {test} from "node:test"
import assert from "node:assert/strict"
import "../desktop/routing.js"
const {route,rank,grade,handoffMessage}=globalThis.DockRouting
const connected={codex:"account",claude:"account"}
const auto=(goal,accounts=connected)=>route(goal,"auto",accounts,true).id
test("Automatic routing selects an engine without authorizing a tool",()=>{
  assert.equal(auto("Summarize my notes"),"local")
  assert.equal(auto("Implement a feedback prompt"),"codex")
  assert.equal(auto("Review the code and recommend improvements"),"claude")
  assert.equal(auto("Schedule our weekly review"),"cloud")
  assert.equal(auto("Fix my project offline"),"local")
  assert.equal(auto("Fix the API",{claude:"account",codex:"missing"}),"claude")
  assert.equal(route("Build an app","local",connected,true).id,"local")
  assert.equal(route("Fix this offline","cloud",connected,true).id,"local")
})
test("recommendation prioritizes fit, then response quality, then latency",()=>{
  const candidates=[{name:"big",bytes:7e9},{name:"a",bytes:2e9},{name:"b",bytes:2e9}]
  assert.equal(rank(candidates,8)[2].fits,false)
  assert.equal(rank(candidates,8,{a:{quality:3,seconds:8},b:{quality:2,seconds:1}})[0].name,"a")
  assert.equal(rank(candidates,8,{a:{quality:3,seconds:8},b:{quality:3,seconds:1}})[0].name,"b")
  assert.equal(grade("B. Restore login access first."),3)
  assert.equal(grade("A. Fix footer before login."),0)
  assert.equal(grade("malformed"),0)
})

test("native handoff acknowledgments are not completion receipts",()=>{
  assert.match(handoffMessage("codex",{kind:"terminalOpened",tool:"codex"}),/No result has been received/)
  assert.match(handoffMessage("claude",{kind:"setupOpened",tool:"claude"}),/No task was sent/)
  assert.match(handoffMessage("codex",{kind:"cancelled",tool:"codex"}),/No task was sent/)
  for(const invalid of [null,true,{}, {kind:"terminalOpened",tool:"claude"}, {kind:"succeeded",tool:"codex"}]){
    assert.match(handoffMessage("codex",invalid),/Couldn’t confirm/)
  }
})
