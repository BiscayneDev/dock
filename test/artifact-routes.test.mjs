import { registerHooks } from "node:module"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

// Exercise route + store + PR staging together, replacing only auth, PostgREST, GitHub network, and inference.
const state = (globalThis.artifactTest = {
  calls: 0,
  ctx: null,
  admin: null,
  ghCfg: { source: "none", token: null, defaultRepo: null, githubLogin: null },
  failStage: false,
})
const stubs = {
  "@/lib/assistant-store": `export const assistantContext=async()=>globalThis.artifactTest.ctx; export const isUuid=s=>/^[a-f0-9-]{36}$/i.test(s)`,
  "@/lib/revise-artifact": `export async function reviseArtifact(ctx,html,note){globalThis.artifactTest.calls++; return html.replace('First',note)}`,
  "@/lib/tenancy": `export const adminClient=()=>globalThis.artifactTest.admin`,
  "@/lib/github-connect-server": `export async function resolveWorkspaceGithubRuntimeConfig(){return globalThis.artifactTest.ghCfg}`,
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/")) return next(new URL("../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    // Queue and factory modules use extensionless relative imports under Next.
    if (ctx.parentURL?.endsWith(".ts") && /^\.{1,2}\//.test(id) && !/\.\w+$/.test(id))
      return next(id + ".ts", ctx)
    return next(id, ctx)
  },
})

const { GET, POST } = await import("../app/api/inbox/artifacts/[id]/route.ts")
const { POST: PUSH } = await import("../app/api/inbox/artifacts/[id]/push/route.ts")
const { GET: list } = await import("../app/api/inbox/artifacts/route.ts")

const id = randomUUID(),
  params = { params: Promise.resolve({ id }) },
  origin = "https://dock.test"
const url = origin + "/api/inbox/artifacts/" + id
const post = (version, note, targetId = id) =>
  POST(
    new Request(origin + "/api/inbox/artifacts/" + targetId, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ version, note }),
    }),
    { params: Promise.resolve({ id: targetId }) },
  )

const rows = [
  {
    id: randomUUID(),
    role: "assistant",
    conversation_id: "chat",
    agent: "chief",
    content: '```html title="Demo"\n<main>First</main>\n```',
    meta: { artifactId: id, artifactTitle: "Demo", artifactVersion: 1, projectId: null },
  },
]

function from(table) {
  assert.equal(table, "messages")
  const filters = {}
  function read() {
    if (
      filters["conversations.workspace_id"] !== "workspace" ||
      filters["conversations.owner_id"] !== "owner" ||
      filters.role !== "assistant"
    )
      return []
    return rows
      .filter(
        (r) =>
          (!filters.id || r.id === filters.id) &&
          (!filters["meta->>artifactId"] || filters["meta->>artifactId"] === r.meta.artifactId),
      )
      .map((r) => ({
        ...r,
        conversations: { project_id: r.meta.projectId ?? null },
        artifact: r.meta.artifactId,
        project: r.meta.projectId ?? null,
        version: r.meta.artifactVersion,
        note: r.meta.artifactNote,
        title: r.meta.artifactTitle,
        binding: r.meta.landingBinding,
      }))
  }
  return {
    select() {
      return this
    },
    eq(k, v) {
      filters[k] = v
      return this
    },
    not() {
      return this
    },
    order() {
      return this
    },
    limit(n) {
      return { data: read().slice(0, n) }
    },
    maybeSingle() {
      return { data: read()[0] }
    },
    insert(row) {
      if (rows.some((r) => r.id === row.id)) return { error: { code: "23505" } }
      rows.unshift(row)
      return { error: null }
    },
  }
}

test("scoped Inbox → exact saved preview → one winning revision → historical read", async () => {
  assert.equal((await list()).status, 401)
  state.ctx = { workspaceId: "other", userId: "owner", supabase: { from } }
  assert.equal((await post(1, "Second")).status, 404)
  state.ctx.workspaceId = "workspace"
  assert.deepEqual(await (await list()).json(), [{ id, title: "Demo", version: 1 }])
  assert.equal((await post(9, "Second")).status, 409)
  assert.equal(state.calls, 0)
  const results = await Promise.all([post(1, "Second"), post(1, "Third")])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const latest = await (await GET(new Request(url), params)).json()
  assert.equal(latest.version, 2)
  assert.equal(latest.landingBinding, null)
  assert.equal(latest.html, `<main>${latest.history[0].note}</main>`)
  assert.equal((await (await GET(new Request(url + "?version=1"), params)).json()).html, "<main>First</main>")
  assert.equal((await post(1, "Late")).status, 409)
  state.ctx.userId = "other"
  assert.equal((await GET(new Request(url), params)).status, 404)
})

test("landingBinding returned on GET and preserved across POST v1 -> v2 revision", async () => {
  const boundId = randomUUID()
  const binding = {
    productRepo: "acme/app",
    landingRepo: "acme/site",
    targetPath: "public/landing.html",
    liveUrl: "https://acme.com/",
  }
  rows.unshift({
    id: randomUUID(),
    role: "assistant",
    conversation_id: "chat-bound",
    agent: "designer",
    content: '```html title="Landing"\n<!doctype html><main>First</main>\n```',
    meta: {
      artifactId: boundId,
      artifactTitle: "Landing",
      artifactVersion: 1,
      projectId: "proj-1",
      landingBinding: binding,
    },
  })
  state.ctx = { workspaceId: "workspace", userId: "owner", supabase: { from } }

  const boundUrl = origin + "/api/inbox/artifacts/" + boundId
  const boundParams = { params: Promise.resolve({ id: boundId }) }

  const v1 = await (await GET(new Request(boundUrl), boundParams)).json()
  assert.equal(v1.version, 1)
  assert.deepEqual(v1.landingBinding, binding)

  const revRes = await post(1, "Updated hero", boundId)
  assert.equal(revRes.status, 200)
  const v2 = await revRes.json()
  assert.equal(v2.version, 2)
  assert.deepEqual(v2.landingBinding, binding)

  // Inserted v2 row persisted landingBinding in meta
  const insertedRow = rows.find((r) => r.meta.artifactId === boundId && r.meta.artifactVersion === 2)
  assert.ok(insertedRow)
  assert.deepEqual(insertedRow.meta.landingBinding, binding)

  const reloaded = await (await GET(new Request(boundUrl), boundParams)).json()
  assert.equal(reloaded.version, 2)
  assert.deepEqual(reloaded.landingBinding, binding)
})

function createMockAdmin() {
  const db = {
    task_runs: [],
    task_run_events: [],
    decisions: [],
    dock_connections: [],
    connector_approvals: [],
    raceNextRunInsert: false,
    failDecisionInsert: false,
  }

  function queryBuilder(table) {
    const tableRows = db[table]
    assert.ok(Array.isArray(tableRows), `Unexpected table: ${table}`)
    const filters = []
    let op = "select"
    let insertPayload = null

    function matched() {
      return tableRows.filter((row) => filters.every((fn) => fn(row)))
    }

    const builder = {
      select() {
        return builder
      },
      eq(col, val) {
        filters.push((r) => r[col] === val)
        return builder
      },
      is(col, val) {
        filters.push((r) => (r[col] ?? null) === val)
        return builder
      },
      in(col, vals) {
        filters.push((r) => vals.includes(r[col]))
        return builder
      },
      order() {
        return builder
      },
      limit() {
        return builder
      },
      insert(payload) {
        op = "insert"
        insertPayload = payload
        if (table === "task_runs") {
          if (db.raceNextRunInsert) {
            db.raceNextRunInsert = false
            if (!tableRows.some((r) => r.id === payload.id)) {
              tableRows.push({ ...payload, created_at: new Date().toISOString() })
            }
            return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } })
          }
          if (tableRows.some((r) => r.id === payload.id)) {
            return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } })
          }
          const created = { ...payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
          tableRows.push(created)
          return Promise.resolve({ data: created, error: null })
        }
        if (table === "task_run_events") {
          const created = { id: randomUUID(), ...payload, created_at: new Date().toISOString() }
          tableRows.push(created)
          return Promise.resolve({ data: created, error: null })
        }
        return builder
      },
      delete() {
        op = "delete"
        const delChain = {
          eq(col, val) {
            filters.push((r) => r[col] === val)
            return delChain
          },
          then(resolve, reject) {
            try {
              const toRemove = new Set(matched())
              db[table] = tableRows.filter((r) => !toRemove.has(r))
              return Promise.resolve({ data: null, error: null }).then(resolve, reject)
            } catch (err) {
              return Promise.reject(err).then(resolve, reject)
            }
          },
        }
        return delChain
      },
      maybeSingle() {
        return Promise.resolve({ data: matched()[0] ?? null, error: null })
      },
      single() {
        if (op === "insert" && table === "decisions") {
          if (db.failDecisionInsert) {
            return Promise.resolve({ data: null, error: { message: "simulated db outage" } })
          }
          const now = new Date().toISOString()
          const created = {
            id: randomUUID(),
            ...insertPayload,
            decided_by: null,
            decided_at: null,
            snoozed_until: null,
            created_at: now,
            updated_at: now,
          }
          tableRows.push(created)
          return Promise.resolve({ data: created, error: null })
        }
        return Promise.resolve({ data: matched()[0] ?? null, error: null })
      },
    }
    return builder
  }

  return {
    db,
    client: {
      from: (table) => queryBuilder(table),
    },
  }
}

test("POST /api/inbox/artifacts/[id]/push enforces auth, CSRF, version, path, repo access, idempotency, race, and orphan cleanup", async (t) => {
  const pushId = randomUUID()
  const binding = {
    productRepo: "acme/app",
    landingRepo: "acme/site",
    targetPath: "public/landing.html",
    liveUrl: "https://acme.com/",
  }
  rows.unshift({
    id: randomUUID(),
    role: "assistant",
    conversation_id: "chat-push",
    agent: "designer",
    content: '```html title="Launch Page"\n<!doctype html><html><body><h1>Ship</h1></body></html>\n```',
    meta: {
      artifactId: pushId,
      artifactTitle: "Launch Page",
      artifactVersion: 2,
      projectId: "proj-push",
      landingBinding: binding,
    },
  })

  const pushUrl = origin + "/api/inbox/artifacts/" + pushId + "/push"
  const pushParams = { params: Promise.resolve({ id: pushId }) }
  const callPush = (body, headers = {}) =>
    PUSH(
      new Request(pushUrl, {
        method: "POST",
        headers: { origin, "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      pushParams,
    )

  const { db, client } = createMockAdmin()
  state.admin = client

  let repoPushAccess = true
  t.mock.method(globalThis, "fetch", async (reqUrl) => {
    const u = String(reqUrl)
    if (u.endsWith("/user")) {
      return new Response(JSON.stringify({ login: "founder" }), {
        status: 200,
        headers: { "content-type": "application/json", "x-oauth-scopes": "repo" },
      })
    }
    if (u.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: "a".repeat(40) } })
    if (u.includes("/repos/")) {
      return new Response(
        JSON.stringify({ id: 71, default_branch: "main", full_name: "acme/site", permissions: { push: repoPushAccess } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    return new Response("not found", { status: 404 })
  })

  // 1. 403 bad origin
  state.ctx = { workspaceId: "workspace", userId: "owner", supabase: { from } }
  assert.equal((await callPush({ version: 2 }, { origin: "https://evil.test" })).status, 403)

  // 2. 401 unauthenticated
  state.ctx = null
  assert.equal((await callPush({ version: 2 })).status, 401)

  // Restore auth
  state.ctx = { workspaceId: "workspace", userId: "owner", isOwner: true, supabase: { from } }

  // 3. 409 stale version
  const staleRes = await callPush({ version: 1 })
  assert.equal(staleRes.status, 409)
  assert.deepEqual(await staleRes.json(), { error: "Artifact has changed", latest: 2 })

  // 4. 400 missing GitHub token
  state.ghCfg = { source: "none", token: null, defaultRepo: null, githubLogin: null }
  const noTokRes = await callPush({ version: 2 })
  assert.equal(noTokRes.status, 400)
  assert.match((await noTokRes.json()).error, /Connect GitHub/)

  // Connect GitHub token
  state.ghCfg = {
    source: "workspace",
    token: "ghp_validtoken1234567890abcd",
    defaultRepo: "acme/site",
    githubLogin: "founder",
  }

  // 5. 400 invalid path (.env or ../) and bound repo mismatch
  assert.equal((await callPush({ version: 2, targetPath: ".env" })).status, 400)
  assert.equal((await callPush({ version: 2, targetPath: "../index.html" })).status, 400)
  const mismatchRes = await callPush({ version: 2, landingRepo: "other/repo" })
  assert.equal(mismatchRes.status, 400)
  assert.match((await mismatchRes.json()).error, /bound to repository acme\/site/)

  // 6. 403 repoPushAccess === false
  repoPushAccess = false
  const noPushRes = await callPush({ version: 2 })
  assert.equal(noPushRes.status, 403)
  assert.match((await noPushRes.json()).error, /lacks write access/)
  repoPushAccess = true

  // 7. stageGithubProposalDecision failure deletes newly inserted task_runs row (0 orphans)
  db.failDecisionInsert = true
  const failStageRes = await callPush({ version: 2 })
  assert.equal(failStageRes.status, 502)
  assert.equal(db.task_runs.length, 0)
  db.failDecisionInsert = false

  // 8. 200 stages PR decision & repeat click returns reused: true with only 1 task_runs row
  const okRes = await callPush({ version: 2 })
  assert.equal(okRes.status, 200)
  const firstBody = await okRes.json()
  assert.equal(firstBody.ok, true)
  assert.equal(firstBody.repo, "acme/site")
  assert.equal(firstBody.targetPath, "public/landing.html")
  assert.equal(firstBody.reused, false)
  assert.match(firstBody.branchName, /^dock\/landing-sync-v2-[0-9a-f]{8}$/)
  assert.equal(db.task_runs.length, 1)
  assert.equal(db.decisions.length, 1)

  const repeatRes = await callPush({ version: 2 })
  assert.equal(repeatRes.status, 200)
  const repeatBody = await repeatRes.json()
  assert.equal(repeatBody.ok, true)
  assert.equal(repeatBody.decisionId, firstBody.decisionId)
  assert.equal(repeatBody.reused, true)
  assert.equal(db.task_runs.length, 1)
  assert.equal(db.decisions.length, 1)

  // 9. Concurrent 23505 race on a fresh artifact succeeds cleanly
  const raceId = randomUUID()
  rows.unshift({
    id: randomUUID(),
    role: "assistant",
    conversation_id: "chat-race",
    agent: "designer",
    content: '```html title="Race Page"\n<!doctype html><html><body><h1>Race</h1></body></html>\n```',
    meta: {
      artifactId: raceId,
      artifactTitle: "Race Page",
      artifactVersion: 1,
      projectId: null,
    },
  })
  db.raceNextRunInsert = true
  const raceRes = await PUSH(
    new Request(origin + "/api/inbox/artifacts/" + raceId + "/push", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ version: 1, landingRepo: "acme/site", targetPath: "app/page.tsx" }),
    }),
    { params: Promise.resolve({ id: raceId }) },
  )
  assert.equal(raceRes.status, 200)
  const raceBody = await raceRes.json()
  assert.equal(raceBody.ok, true)
  assert.equal(raceBody.targetPath, "app/page.tsx")
  assert.equal(db.task_runs.length, 2)
})
