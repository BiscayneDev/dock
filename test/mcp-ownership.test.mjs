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
  const source = readFileSync(new URL("../app/api/" + path + "/route.ts", import.meta.url), "utf8")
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
  const manage = method => management[method](new Request("https://dock.invalid/api/agent-tokens?id=token", { method }))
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
