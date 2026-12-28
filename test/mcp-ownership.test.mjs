import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { createHash, randomBytes } from "node:crypto"
import ts from "typescript"
import * as protocol from "../lib/mcp-protocol.ts"
import * as rules from "../lib/agent-token-rules.ts"
import { resolveCreatorUserId } from "../lib/creator-permissions.ts"

function route(path, deps) {
  const source = readFileSync(new URL(path === "auth" ? "../lib/agent-token-auth.ts" : "../app/api/" + path + "/route.ts", import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const exports = {}
  runInNewContext(outputText, { exports, require: () => deps, process: { env: {} }, URL })
  return exports
}

const briefId = "8fc031e5-9b60-4601-a79d-5ae12a00e5f0"
function fixture() {
  const tables = {
    workspaces: { id: "A", owner_id: "owner" },
    agents: { id: "builder", runtime_agent: "builder", kind: "chief_of_staff", workspace_id: "A", config: {} },
    project_briefs: { id: briefId, workspace_id: "A", owner_id: "owner", state: "running", project_id: "p", conversation_id: "thread" },
    projects: { id: "p", workspace_id: "A" },
    conversations: { id: "thread", workspace_id: "A", owner_id: "owner", project_id: "p" },
  }
  const token = { id: "token", scopes: ["read", "file_run"], createdBy: "owner", workspaceId: "A" }
  const viewer = { id: "owner", role: "owner" }
  const tokenOps = [], queued = []
  const db = { from(table) {
    const filters = {}
    if (table === "workspace_agent_tokens") tokenOps.push(filters)
    return {
      select() { return this }, order() { return this }, limit() { return { data: [] } },
      insert(row) { filters.insert = row; return this }, update() { return this },
      single() { return { data: { id: "token" } } },
      eq(key, value) { filters[key] = value; return this },
      maybeSingle() {
        const row = tables[table]
        return { data: row && Object.entries(filters).every(([key, value]) => row[key] === value) ? row : null }
      },
    }
  } }
  const deps = { ...rules, ...protocol, NextResponse: Response, randomBytes, createHash, resolveCreatorUserId,
    adminClient: () => db, sessionClient: async () => db, currentUser: async () => viewer.id ? viewer : null,
    ensureWorkspace: async () => ({ id: "A", role: viewer.role }), authenticateWorkspaceAgentToken: async () => token,
    enqueueRun: async (_, input) => { queued.push(input); return { id: "saved", status: "queued" } },
    resolveModelRef: () => "fixture" }
  const management = route("agent-tokens", deps)
  const mcp = route("mcp", deps)
  const manage = (method, scopes) => management[method](new Request("https://dock.invalid/api/agent-tokens?id=token", { method, body: scopes && JSON.stringify({ scopes }) }))
  const file = args => mcp.POST(new Request("https://dock.invalid/api/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 1,
      params: { name: "dock_file_run", arguments: { prompt: "Check README", ...args } } }),
  }))
  return { viewer, token, tokenOps, queued, tables, manage, file }
}

test("token listing, minting and revocation require the canonical owner and matching role", async () => {
  const h = fixture()
  for (const method of ["GET", "POST", "DELETE"]) {
    for (const [id, role, status] of [[null, "owner", 401], ["peer", "member", 403], ["former", "owner", 403], ["owner", "member", 403]]) {
      Object.assign(h.viewer, { id, role })
      assert.equal((await h.manage(method)).status, status)
    }
  }
  assert.equal(h.tokenOps.length, 0)
  Object.assign(h.viewer, { id: "owner", role: "owner" })
  assert.equal((await h.manage("GET")).status, 200)
  assert.equal((await h.manage("POST")).status, 201)
  assert.equal((await h.manage("DELETE")).status, 200)
  assert.equal(h.tokenOps[0].workspace_id, "A")
  assert.equal(h.tokenOps[1].insert.created_by, "owner")
  assert.equal(h.tokenOps[1].insert.workspace_id, "A")
  assert.deepEqual(h.tokenOps[2], { id: "token", workspace_id: "A" })
})

test("MCP checks the current creator and preserves autonomous owners and standalone filing", async () => {
  const h = fixture()
  for (const creator of [null, "peer", "former"]) {
    h.token.createdBy = creator
    assert.equal((await h.file()).status, 401)
  }
  h.token.createdBy = h.tables.workspaces.owner_id = "synthetic-owner"
  h.token.agent = { runtimeKey: "builder", signupMode: "autonomous" }
  h.token.scopes = ["read"]
  assert.equal((await (await h.file()).json()).result.isError, true)
  assert.equal(h.queued.length, 0)
  h.token.scopes.push("file_run")
  assert.equal((await h.file({ projectId: "foreign" })).status, 200)
  assert.equal(h.queued.length, 1)
  assert.equal(h.queued[0].ownerId, "synthetic-owner")
  assert.equal(h.queued[0].actorRef, "token")
  assert.equal(h.queued[0].projectId, null)
})

test("MCP validates the exact running brief and its result destination before enqueue", async () => {
  const h = fixture()
  for (const id of [null, "", 1, "invalid", briefId.replace("8", "9")]) {
    assert.equal((await (await h.file({ briefId: id })).json()).result.isError, true)
  }
  for (const [table, key, value] of [
    ["project_briefs", "workspace_id", "B"], ["project_briefs", "owner_id", "peer"],
    ["project_briefs", "state", "proposed"], ["project_briefs", "state", "cancelled"],
    ["projects", "workspace_id", "B"], ["conversations", "project_id", "moved"],
    ["conversations", "workspace_id", "B"], ["conversations", "owner_id", "peer"],
    ["agents", "config", { createdBy: "peer" }],
  ]) {
    const old = h.tables[table][key]
    h.tables[table][key] = value
    assert.equal((await (await h.file({ briefId })).json()).result.isError, true, table + "." + key)
    h.tables[table][key] = old
  }
  assert.equal(h.queued.length, 0)
  const reply = await (await h.file({ briefId: briefId.toUpperCase(), projectId: "foreign" })).json()
  assert.equal(JSON.parse(reply.result.content[0].text).status, "queued")
  assert.equal(h.queued.length, 1)
  assert.equal(h.queued[0].briefId, briefId)
  assert.equal(h.queued[0].projectId, "p")
})

test("standalone work rejects a peer creator before enqueue", async () => {
  const h = fixture()
  h.tables.agents.config = { createdBy: "peer" }
  assert.equal((await (await h.file({})).json()).result.isError, true)
  assert.equal(h.queued.length, 0)
})

import * as signup from "../lib/agent-signup.ts"
import * as roster from "../lib/swarm-roster.ts"

test("signup rejects all credential delegation and session faults while retaining owner and autonomous signup", async () => {
  async function register({ headers = {}, user = { id: "owner" }, role = "owner", owner = "owner", error = null }) {
    const writes = []
    const admin = {
      auth: { admin: { async createUser() { writes.push(["auth"]); return { data: { user: { id: "synthetic" } } } } } },
      from(table) {
        let row
        return {
          select() { return this }, eq() { return this }, gte() { return this }, order() { return this },
          limit() { return { data: [] } }, maybeSingle() { return { data: { owner_id: owner } } },
          upsert(value) { writes.push([table,value]); return {} },
          insert(value) { writes.push([table,value]); row = value; return this },
          single() { return { data: { ...row, id: table } } },
        }
      },
    }
    const api = route("agents/signup", {
      ...rules, ...signup, ...roster, createHash, randomBytes, NextResponse: Response, adminClient: () => admin,
      sessionClient: async () => ({ auth: { getUser: async () => ({ data: { user }, error }) } }),
      ensureWorkspace: async () => ({ id: "A", role }), DEFAULT_CHIEF_NAME: "Chief", CHIEF_RUNTIME_AGENT: "vic",
    })
    const res = await api.POST(new Request("https://dock.invalid/api/agents/signup", { method:"POST", headers, body:'{"name":"Hermes"}' }))
    if (res.status !== 201) assert.deepEqual(writes, [])
    else {
      const token = writes.find(([t]) => t === "workspace_agent_tokens")[1]
      assert.equal(token.created_by, user?.id ?? "synthetic")
      assert.equal(token.workspace_id, user ? "A" : "workspaces")
    }
    return res.status
  }
  for (const headers of [{authorization:""}, {authorization:"Bearer arbitrary"}, {"x-dock-agent-token":"bad"}]) {
    assert.equal(await register({ headers }), 403)
    assert.equal(await register({ headers, user:null }), 403)
  }
  assert.equal(await register({role:"member"}),403)
  assert.equal(await register({owner:"peer"}),403)
  assert.equal(await register({user:null,error:{name:"NetworkError"}}),503)
  assert.equal(await register({}),201)
  assert.equal(await register({user:null,error:{name:"AuthSessionMissingError"}}),201)
})

test("shared bearer authentication and dispatch require current owner, token and agent", async () => {
  const raw = "dock_" + "a".repeat(43)
  const tables = {
    workspaces:{id:"A",owner_id:"owner"},
    workspace_agent_tokens:{id:"token",workspace_id:"A",created_by:"owner",revoked_at:null,scopes:["file_run"],token_hash:createHash("sha256").update(raw).digest("hex")},
    agents:{workspace_id:"A",runtime_agent:"builder",id:"agent",config:{}},
  }
  const db = { from(table) {
    let match = true
    return {
      select(){return this},order(){return this},limit(){return {data:[]}},update(){return this},
      eq(k,v){match &&= tables[table][k] === v;return this},is(k,v){return this.eq(k,v)},
      then(resolve){resolve({})},maybeSingle(){return {data:match ? tables[table] : null}},
    }
  }}
  const auth = route("auth",{ ...rules,createHash })
  const login = () => auth.authenticateWorkspaceAgentToken(new Request("https://dock.invalid",{headers:{authorization:"Bearer "+raw}}),db)
  const run = {actorKind:"agent_token",workspaceId:"A",ownerId:"owner",actorRef:"token",agentKey:"builder",agentId:"agent",payload:{}}
  const allowed = changes => auth.authorizeAgentRun(db,{...run,...changes})
  assert.equal((await login()).id,"token")
  assert.equal(await allowed(),true)
  assert.equal(await allowed({agentId:null,payload:{tinker:{}}}),true)
  for(const change of [{actorRef:null},{actorRef:"other"},{workspaceId:"B"},{ownerId:"peer"},{actingAs:"peer"},{agentId:null},{agentId:"other"},{agentKey:"other"}]) assert.equal(await allowed(change),false)
  for(const [table,key,value] of [["workspaces","owner_id","peer"],["workspace_agent_tokens","created_by",null],["workspace_agent_tokens","created_by","peer"],["workspace_agent_tokens","revoked_at","today"],["workspace_agent_tokens","scopes",["read"]],["agents","config",{createdBy:"peer"}]]) {
    const prior=tables[table][key]
    tables[table][key]=value
    if(key!=="scopes" && table!=="agents")assert.equal(await login(),null)
    assert.equal(await allowed(),false)
    tables[table][key]=prior
  }
})

import { parseReport } from "../lib/external-report.ts"

test("report is opt-in only and does not grant reading, signup, approval or execution", () => {
  assert.deepEqual(rules.allowedToolNames(["report"]),["dock_report_pr"])
  assert.deepEqual(protocol.toolsFor(["report"]).map(t=>t.name),["dock_report_pr"])
  assert.equal(protocol.toolsFor(["read","file_run","approve"]).some(t=>t.name==="dock_report_pr"),false)
  assert.equal(signup.validateAgentSignupInput({scopes:["report"]}).ok,false)
  const input = {projectId:briefId, title:"Review", commit:"a".repeat(40), prUrl:"https://github.com/Example/App/pull/65"}
  assert.equal(parseReport(input).prUrl,"https://github.com/example/app/pull/65")
  for (const path of ["../pull/1","%2e%2e/pull/1","App/pull/01","App/pull/1?x","App/pull/2#x","App/pull/1/"])
    assert.equal(parseReport({...input,prUrl:"https://github.com/Example/"+path}),null)
  for (const invalid of [{title:"line\nbreak"},{title:"x".repeat(121)},{commit:"HEAD"},{projectId:"fake"},
    {prUrl:"https://github.com@bad.invalid/a/b/pull/1"},{prUrl:"http://github.com/a/b/pull/1"},{column:"done"},{verified:true}])
    assert.equal(parseReport({...input,...invalid}),null)
})

test("only the signed-in owner can opt into a dedicated report-only token", async () => {
  const h = fixture()
  h.viewer.role = "member"
  assert.equal((await h.manage("POST", ["report"])).status, 403)
  h.viewer.role = "owner"
  assert.equal((await h.manage("POST", ["read","report"])).status, 400)
  assert.equal(h.tokenOps.length, 0)
  const response = await h.manage("POST", ["report"])
  assert.equal(response.status, 201)
  const { token } = await response.json()
  // Freeze the pre-digest parser from task-writing preview c0717cbf.
  const AGENT_TOKEN_PREFIX = "dock_"
  const REPORT_TOKEN_PREFIX = "dock-report_"
  const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/
  function previewAccepts(token) {
    if (token.startsWith(REPORT_TOKEN_PREFIX)) return TOKEN_BODY.test(token.slice(REPORT_TOKEN_PREFIX.length))
    if (!token.startsWith(AGENT_TOKEN_PREFIX)) return false
    return TOKEN_BODY.test(token.slice(AGENT_TOKEN_PREFIX.length))
  }
  const obsolete = token.replace("dock-report-v2_", REPORT_TOKEN_PREFIX)
  assert.equal(previewAccepts(obsolete), true)
  assert.equal(previewAccepts(token), false)
  assert.equal(rules.isAgentTokenFormat(obsolete), false)
  assert.ok(token.startsWith("dock-report-v2_") && rules.isAgentTokenFormat(token))
  assert.ok(!token.startsWith(rules.AGENT_TOKEN_PREFIX))
  assert.deepEqual(Array.from(h.tokenOps[0].insert.scopes), ["report"])
})

import { reportExternalPr } from "../lib/external-report-store.ts"

test("reporting inserts only unverified knowledge with no client prose in recall fields", async () => {
  const input = {projectId:briefId, title:"Owner's \"test\" PR: #65", commit:"a".repeat(40), prUrl:"https://github.com/Example/App/pull/65"}
  const token = {workspaceId:"workspace", createdBy:"owner", id:"issuer", scopes:["report"], label:"Studio"}
  const db = {from(table) {
    if(table==="projects") return {
      select(){return this}, eq(){return this}, maybeSingle(){return {data:{name:"Studio"}}},
    }
    assert.equal(table,"knowledge_documents")
    return {insert(row) {
      assert.equal(row.type,"domain")
      assert.equal(row.trust_tier,"unverified")
      assert.equal(row.frontmatter.extensions.external_pr_v1.title,input.title)
      assert.ok(![row.title,row.description,row.body].join(" ").includes(input.title))
      return {error:null}
    }}
  }}
  const receipt = await reportExternalPr(db,token,input)
  assert.match(receipt.reportId,/^domain\/external-pr-v1\/[a-f0-9]{64}$/)
  assert.equal(receipt.verification,"unverified")
  assert.equal("taskId" in receipt,false)
})
