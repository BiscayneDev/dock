import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as protocol from "../lib/mcp-protocol.ts"
import { sanitizeVerification } from "../lib/builder-verification.ts"
import { hasScope } from "../lib/agent-token-rules.ts"
import { readRef } from "../lib/tinker/contract.ts"
import { readStoredCrossModelCritique } from "../lib/critic-gate.ts"

const name = "dock_submit_verification"
const runId = "609cece0-73d9-4ab7-8eb6-e67dae84a8f1"
const output = "Delivered the fix.\n"
const outputHash = createHash("sha256").update(output).digest("hex")
const checks = {
  repo:"org/app", base:"a".repeat(40), fix:"b".repeat(40), fn:"compute",
  scenario:"repro.mjs", summary:"Fix total rounding.", toolVersion:"2.0.0",
  before:{exit:1,traced:true}, after:{exit:0,traced:true},
  scenarioHash:"c".repeat(64), patchHash:"d".repeat(64),
}
const args = { runId, outputHash, checks }
const route = readFileSync(new URL("../app/api/mcp/route.ts",import.meta.url),"utf8")
const { outputText } = ts.transpileModule(route,{compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS }})

// Exercise actual route auth, output binding, event writes and read projection.
// Replace only token and database I/O at the boundary.
function fixture(origin) {
  const token = { id:"ci", workspaceId:"ws", createdBy:"user", scopes:["read","approve"] }
  const run = { id:runId, workspace_id:"ws", owner_id:"user", actor_ref:"author", agent_key:"builder", status:"succeeded", payload:{}, output }
  const target = { workspace_id:"ws", owner_id:"user", repo:"org/app", repo_id:1 }
  const events = []
  const tables = { agents:[{id:"builder",workspace_id:"ws",runtime_agent:"builder"}], task_runs:[run], workspaces:[{id:"ws",owner_id:"user"}], beacon_targets:[target], task_run_events:events }
  const admin = { from(table) {
    const filters = {}
    return {
      select(){return this}, eq(k,v){filters[k]=v;return this}, order(){return this}, limit(){return this},
      maybeSingle(){return {data:tables[table].find(row => Object.entries(filters).every(([k,v])=>row[k]===v))}},
      insert(event) {
        assert.equal(table,"task_run_events")
        events.unshift({...event,created_at:"today"})
        return {error:null}
      },
    }
  }}
  const deps = { ...protocol, hasScope, readRef, createHash, readStoredCrossModelCritique, NextResponse:Response,
    adminClient:()=>admin, authenticateWorkspaceAgentToken:async()=>token,
    resolveCreatorUserId:()=>token.createdBy, resolveModelRef:()=>"fixture",
    enqueueRun:async()=>({ id:runId, status:"queued" }), sanitizeVerification }
  const exports = {}
  runInNewContext(outputText,{exports,require:()=>deps,process:{env:{NEXT_PUBLIC_APP_URL:origin}}})
  const call = async (tool=name,input=args) => {
    const response = await exports.POST(new Request("https://dock.example/api/mcp",{
      method:"POST",headers:{host:"untrusted.invalid","x-forwarded-host":"untrusted.invalid"},body:JSON.stringify({id:1,jsonrpc:"2.0",method:"tools/call",params:{name:tool,arguments:input}}),
    }))
    const {result} = await response.json()
    if (result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return { call, token, run, target, events }
}

test("verification requires a separate owner approve token and an eligible enrolled run", async () => {
  assert.equal(protocol.toolsFor(["read","file_run"]).some(t=>t.name===name),false)
  const tool = protocol.toolsFor(["approve"]).find(t=>t.name===name)
  assert.deepEqual(tool.inputSchema.required,["runId","outputHash","checks"])
  assert.equal(tool.inputSchema.additionalProperties,false)
  assert.equal(tool.inputSchema.properties.checks.type,"object")
  for (const change of [
    h=>h.token.scopes=["read","file_run"], h=>h.token.createdBy=null, h=>h.token.createdBy="member",
    h=>h.token.id="author", h=>h.token.workspaceId="other", h=>h.run.workspace_id="other",
    h=>h.run.owner_id="member", h=>h.run.agent_key="chief", h=>h.run.status="running",
    h=>h.run.payload.tinker={}, h=>h.target.workspace_id="other", h=>h.target.owner_id="other",
    h=>h.target.repo="org/elsewhere", h=>h.run.output="changed",
  ]) {
    const h=fixture()
    change(h)
    await assert.rejects(h.call())
    assert.equal(h.events.length,0)
  }
})

test("only sanitized matching checks are returned and no raw trace or credential is echoed", async () => {
  const h=fixture()
  for (const input of [{...args,trace:"data"},{...args,checks:{...checks,trace:"data"}},{...args,tokenId:"other"}]) {
    await assert.rejects(h.call(name,input))
  }
  assert.deepEqual(await h.call(),{runId,outputHash,recorded:true})
  assert.equal(h.events.length,1)
  assert.equal(h.events[0].kind,"builder_verification")
  assert.deepEqual(JSON.parse(JSON.stringify(h.events[0].data)),{checks,outputHash,tokenId:"ci"})
  const get = () => h.call("dock_get_run",{runId})
  const result = await get()
  assert.equal(result.outputHash,outputHash)
  assert.deepEqual(result.verification,{checks,outputHash,createdAt:"today"})
  h.run.output = "updated"
  assert.equal((await get()).verification,null)
  h.run.output = output
  h.events[0].data.checks = { trace:"untrusted" }
  assert.equal((await get()).verification,null)
})

test("MCP run receipts use the same owner link regardless of caller origin or supplied URL", async () => {
  const h = fixture("https://dock.example/")
  const input = { agentKey:"builder", prompt:"Review this change", runUrl:"https://untrusted.invalid" }
  await assert.rejects(h.call("dock_file_run",input),/scope/)
  h.token.scopes.push("file_run")
  const ack = await h.call("dock_file_run",input)
  assert.deepEqual(ack,{ runId, status:"queued", agentKey:"builder", mode:"plan", budgetCents:100,
    runUrl:"https://dock.example/work?run="+runId })
  const read = await h.call("dock_get_run",{runId})
  assert.equal(read.runUrl,ack.runUrl)
  assert.equal(read.run.status,"succeeded")
  await assert.rejects(h.call("dock_get_run",{runId:"bad"}),/uuid/)
  for (const bad of ["http://example.org","https://token@example.org","https://example.org/?secret=x"])
    assert.equal((await fixture(bad).call("dock_get_run",{runId})).runUrl,null)
})
