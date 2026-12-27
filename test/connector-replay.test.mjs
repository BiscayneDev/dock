import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as rules from "../lib/connector-rules.ts"
import * as chief from "../lib/chief-key.ts"
import * as tasks from "../lib/task-runs.ts"
import * as links from "../lib/dock-deep-links.ts"
import * as mode from "../lib/agent-mode.ts"

// Exercise the real POST, bearer verifier, queue insert and callbacks without a worker or network.
function load(path, deps) {
  const src = readFileSync(new URL("../" + path + ".ts", import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const exports = {}
  runInNewContext(outputText, { exports, Error, require: () => deps, process: { env: {} } })
  return exports
}

const id = "12345678-1234-4234-8234-123456789abc"
const secret = rules.newConnectorSecret()
const token = rules.formatConnectorToken(id, secret)
const intent = { message: "Review forecast", client_message_id: "a".repeat(64) }

function harness(database) {
  const connection = { id, owner_id: "owner", workspace_id: "workspace", link_ref: "original_link_ref",
    token_salt: "synthetic-salt", token_hash: rules.hashConnectorSecret("synthetic-salt", secret), revoked_at: null }
  const runs = [], scheduled = [], sent = [], approvals = []
  const admin = { from(table) {
    const filters = {}
    let insert, connector
    return {
      select() { return this },
      eq(k, v) { filters[k] = v; return this },
      contains(_, value) { connector = value.connector; return this },
      limit() { return this }, order() { return this },
      insert(value) { insert = value; return this },
      single() {
        if (table === "connector_approvals") { approvals.push(insert); return { data: { id: "approval" } } }
        assert.equal(table, "task_runs")
        if (runs.length) return { error: { message: "task_runs_connector_dedupe" } }
        runs.push({ id: "run", ...insert })
        return { data: runs[0] }
      },
      maybeSingle() {
        const row = {
          dock_connections: connection, task_runs: runs[0], agents: { display_name: "Chief" },
          task_run_events: { data: { actionId: "action", type: "review" } },
        }[table]
        if (connector) assert.deepEqual({ ...connector }, { connection_id: id, client_message_id: intent.client_message_id })
        const matches = row && Object.entries(filters).every(([k, v]) => !(k in row) || row[k] === v)
        return { data: matches ? row : null }
      },
    }
  } }
  const deps = { ...rules, ...chief, ...tasks, ...links, ...mode, NextResponse: Response,
    adminClient: () => database ?? admin, chiefKey: async () => "vic", resolveModelRef: () => "fixture/model",
    after: cb => scheduled.push(cb), sendConnectorEvent: async event => sent.push(event) }
  const hooks = load("lib/connector-events", deps)
  Object.assign(deps, hooks, load("lib/queue", deps))
  Object.assign(deps, load("lib/connector", deps))
  const { POST } = load("app/api/connector/runs/route", deps)
  const post = (body = intent) => POST(new Request("https://dock.invalid/api/connector/runs", {
    method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(body),
  }))
  const notify = async () => {
    await hooks.connectorApprovalParked(admin, "run")
    await hooks.connectorRunFinished(admin, "run", { status: "succeeded", output: "Outcome" })
  }
  return { connection, runs, post, scheduled, sent, approvals, notify }
}

test("lost ACK reuses only the same direct intent, including a concurrent insert", async () => {
  const { post, runs, scheduled } = harness()
  const responses = await Promise.all([post(), post()])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201])
  for (const r of responses) assert.deepEqual(await r.json(), { run_id: "run", agent_name: "Chief" })
  assert.equal((await post({ ...intent, message: " Review forecast " })).status, 200)
  assert.equal((await post({ ...intent, message: "Different request" })).status, 409)
  assert.equal((await post({ ...intent, agent: "builder" })).status, 409)
  for (const key of ["owner_id", "workspace_id", "acting_as", "actor_kind", "project_id"]) {
    const original = runs[0][key]
    runs[0][key] = "other"
    assert.equal((await post()).status, 409, key)
    runs[0][key] = original
  }
  assert.equal(runs.length, 1)
  assert.equal(scheduled.length, 1)
})

test("competing prompts with one client ID cannot receive the same success", async () => {
  const { post, scheduled } = harness()
  const replies = await Promise.all([post(), post({ ...intent, message: "Other prompt" })])
  assert.deepEqual(replies.map(r => r.status).sort(), [201, 409])
  assert.equal(scheduled.length, 1)
})

test("both approval and result callbacks require the original live connection scope", async () => {
  const { connection, post, notify, approvals, sent } = harness()
  assert.equal((await post()).status, 201)
  await notify()
  assert.deepEqual(sent.map(e => e.type), ["approval.requested", "run.update"])
  for (const key of ["owner_id", "workspace_id", "revoked_at"]) {
    const original = connection[key]
    connection[key] = "other"
    await notify()
    connection[key] = original
  }
  assert.equal(approvals.length, 1)
  assert.equal(sent.length, 2)
})

// Optional integration run with the existing disposable adapter dependencies.
if (process.env.POSTGREST_BIN) test("PostgREST serializes direct retries through the shipped unique index", async t => {
  const { cluster } = await import("../scripts/builder-adapter/postgres.mjs")
  const { startPostgrest } = await import("../scripts/builder-adapter/postgrest.mjs")
  const { mkdtempSync, rmSync } = await import("node:fs")
  const root = mkdtempSync("/tmp/dock-replay-")
  const owner = "10000000-0000-4000-8000-000000000001"
  const pg = await cluster(root, t)
  const { db, session } = await startPostgrest(pg, t, async client => {
    await client.query(readFileSync(new URL("../db/migrations/0008_connector.sql", import.meta.url), "utf8"))
    await client.query(`
      alter table agents add display_name text, add kind text, add runtime_agent text, add workspace_id uuid;
      grant all on all tables in schema public to service_role;
      insert into users values ('${owner}');
      insert into workspaces values (gen_random_uuid(), '${owner}');
    `)
    const salt = "synthetic-test-salt"
    await client.query(`insert into dock_connections(id,owner_id,workspace_id,token_salt,token_hash,link_ref)
      select $1,owner_id,id,$2,$3,'original_link_ref' from workspaces`, [id, salt, rules.hashConnectorSecret(salt, secret)])
  })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { post, scheduled } = harness(session("service_role", owner))
  const replies = await Promise.all([post(), post(), post()])
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 200, 201])
  const { rows } = await db.query("select id,status,spent_cents from task_runs")
  assert.equal(rows.length, 1)
  for (const r of replies) assert.equal((await r.json()).run_id, rows[0].id)
  assert.equal(rows[0].status, "queued")
  assert.equal(rows[0].spent_cents, 0)
  assert.equal((await post({ ...intent, message: "Other prompt" })).status, 409)
  assert.equal(scheduled.length, 1)
  assert.equal((await db.query("select kind from task_run_events")).rowCount, 1)
  await db.query("update dock_connections set revoked_at=now()")
  assert.equal((await post()).status, 401)
})
