import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const runner = fileURLToPath(new URL("../scripts/pinpoint-regression.mjs",import.meta.url))
const scenario = `import assert from "node:assert/strict"
import { total } from "./price.ts"
console.log("DO_NOT_LEAK")
assert.equal(total(100), 25, "PINPOINT_REGRESSION")
`
const beforeCode = "export function total(cents: number){return cents}"
const afterCode = "export function total(cents: number){return cents / 4}"

function check(t, {before=beforeCode, after=afterCode, driver=scenario, other=driver, name="total"}={}) {
  const scratch = mkdtempSync(join(tmpdir(),"pin-test-"))
  t.after(()=>rmSync(scratch,{recursive:true,force:true}))
  const [a,b] = ["old","new"].map(part=>join(scratch,part))
  for (const [dir,code,text] of [[a,before,driver],[b,after,other]]) {
    mkdirSync(dir)
    writeFileSync(join(dir,"price.ts"),code)
    writeFileSync(join(dir,"check.mjs"),text)
    writeFileSync(join(dir,"AGENTS.md"),"unchanged")
  }
  const result = spawnSync(process.execPath,[runner,"--before",a,"--after",b,
    "--scenario","check.mjs","--function",name], {
    encoding:"utf8",env:{...process.env,TMPDIR:scratch,PIN_TEST_SECRET:"DO_NOT_LEAK"},timeout:40000,
  })
  assert.equal(result.stderr,"")
  assert.doesNotMatch(result.stdout,/DO_NOT_LEAK|check\.mjs|price\.ts|PINPOINT_REGRESSION|AssertionError|pin-test-/)
  const evidence = JSON.parse(result.stdout)
  assert.equal(result.status,evidence.verified ? 0 : 1)
  assert.deepEqual(readdirSync(scratch).sort(),["new","old"])
  for (const dir of [a,b]) {
    assert.deepEqual(readdirSync(dir).sort(),["AGENTS.md","check.mjs","price.ts"])
    assert.equal(readFileSync(join(dir,"AGENTS.md"),"utf8"),"unchanged")
  }
  return evidence
}

const options = {skip:Number(process.versions.node.split(".")[0]) < 26 && "requires Node 26 network permissions"}
test("verifies a marked failure and fix, including grouped TypeScript calls, with no trace residue",options,t=>{
  assert.deepEqual(check(t),{
    verified:true,scenarioHash:createHash("sha256").update(scenario).digest("hex"),
    before:{exit:1,traced:true},after:{exit:0,traced:true},
  })
})
test("a crash, an unmarked failure, a green baseline or a still-broken fix is insufficient",options,t=>{
  for(const driver of [scenario.replace("PINPOINT_REGRESSION","OTHER"),scenario.replace("assert.equal","throw Error('DO_NOT_LEAK');assert.equal")]) {
    assert.deepEqual(check(t,{driver}),{verified:false,reason:"expected_assertion_missing"})
  }
  assert.deepEqual(check(t,{before:afterCode}),{verified:false,reason:"expected_assertion_missing"})
  assert.deepEqual(check(t,{after:beforeCode}),{verified:false,reason:"after_failed"})
})
test("the same scenario and actual calls in both snapshots are required",options,t=>{
  assert.deepEqual(check(t,{other:scenario+"\n"}),{verified:false,reason:"scenario_changed"})
  assert.deepEqual(check(t,{name:"unobserved",before:beforeCode+"; export function unobserved(){}"}),{verified:false,reason:"before_trace_missing"})
  assert.deepEqual(check(t,{after:"function substitute(){return 25}; export {substitute as total}"}),{verified:false,reason:"after_trace_missing"})
})
test("the fixture has no inherited credentials or network and child-process permissions",options,t=>{
  const driver = scenario.replace("console.log",`assert.equal(process.env.PIN_TEST_SECRET,undefined)
assert.equal(process.permission.has('net'),false)
assert.equal(process.permission.has('child'),false)
console.log`)
  assert.equal(check(t,{driver}).verified,true)
})

test("traces Beacon checkReply with its native TypeScript critic-gate import",options,t=>{
  const scratch = mkdtempSync(join(tmpdir(),"pin-beacon-"))
  t.after(()=>rmSync(scratch,{recursive:true,force:true}))
  const source = readFileSync(new URL("../lib/beacon-quality.ts",import.meta.url),"utf8")
  const critic = readFileSync(new URL("../lib/critic-gate.ts",import.meta.url),"utf8")
  const driver = `import assert from "node:assert/strict"
import { checkReply } from "./lib/beacon-quality.ts"
assert.equal(checkReply("Return only JSON", "not-json", [], false), "invalid-json", "PINPOINT_REGRESSION")
`
  // Deliberately introduce a regression solely in the disposable before fixture.
  const broken = source.replace('return "invalid-json"', 'return "unchecked"')
  assert.notEqual(source,broken)
  const [before,after] = ["before","after"].map(name=>join(scratch,name))
  for (const directory of [before,after]) {
    mkdirSync(join(directory,"lib"),{recursive:true})
    writeFileSync(join(directory,"lib/critic-gate.ts"),critic)
    writeFileSync(join(directory,"lib/beacon-quality.ts"),directory===before?broken:source)
    writeFileSync(join(directory,"scenario.mjs"),driver)
  }
  const result = spawnSync(process.execPath,[runner,"--before",before,"--after",after,
    "--scenario","scenario.mjs","--function","checkReply"], {
    encoding:"utf8",env:{...process.env,TMPDIR:scratch},timeout:40000,
  })
  assert.equal(result.stderr,"")
  assert.deepEqual(JSON.parse(result.stdout),{
    verified:true,scenarioHash:createHash("sha256").update(driver).digest("hex"),
    before:{exit:1,traced:true},after:{exit:0,traced:true},
  })
  assert.equal(result.status,0)
  assert.deepEqual(readdirSync(scratch).sort(),["after","before"])
})
