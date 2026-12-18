import { registerHooks } from "node:module"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { serializeLandingBindingToMemory } from "../lib/landing-sync.ts"

const ORIGIN = "https://dock.test"

const db = {
  workspaces: [],
  projects: [],
  agents: [],
  memory_items: [],
  conversations: [],
  project_briefs: [],
  ledger_entries: [],
  task_runs: [],
}

function resetDb() {
  db.workspaces = [
    { id: "ws-1", building: "Dock", main_goal: "Ship autonomous teams" },
    { id: "ws-2", building: "Other", main_goal: "Other goal" },
  ]
  db.projects = [
    { id: "proj-1", workspace_id: "ws-1", name: "Dock-Core", goal: "Core runtime" },
    { id: "proj-2", workspace_id: "ws-2", name: "Dock-Core", goal: "Other tenant project" },
  ]
  db.agents = [
    {
      id: "ag-chief",
      workspace_id: "ws-1",
      kind: "chief_of_staff",
      display_name: "Chief",
      role: "Chief of Staff",
      runtime_agent: "chief",
    },
    {
      id: "ag-builder",
      workspace_id: "ws-1",
      kind: "specialist",
      display_name: "Builder",
      role: "Builder",
      runtime_agent: "builder",
    },
    {
      id: "ag-designer",
      workspace_id: "ws-1",
      kind: "specialist",
      display_name: "Designer",
      role: "Product Designer",
      runtime_agent: "designer",
    },
  ]
  db.memory_items = []
  db.conversations = []
  db.project_briefs = []
  db.ledger_entries = []
  db.task_runs = []
}

function makeQuery(table) {
  const rows = db[table]
  assert.ok(Array.isArray(rows), `unexpected table: ${table}`)

  const eqFilters = []
  const likeFilters = []
  let orderSpec = null
  let limitCount = null
  let pendingOp = null
  let pendingPayload = null

  function matches(row) {
    for (const [k, v] of eqFilters) {
      if (row[k] !== v) return false
    }
    for (const [k, pattern] of likeFilters) {
      const val = typeof row[k] === "string" ? row[k] : ""
      if (pattern.endsWith("%")) {
        const prefix = pattern.slice(0, -1)
        if (!val.startsWith(prefix)) return false
      } else if (val !== pattern) {
        return false
      }
    }
    return true
  }

  function execute() {
    if (pendingOp === "insert") {
      const items = Array.isArray(pendingPayload) ? pendingPayload : [pendingPayload]
      const now = new Date().toISOString()
      const inserted = items.map((item) => {
        const record = {
          id: item.id ?? randomUUID(),
          created_at: item.created_at ?? now,
          updated_at: item.updated_at ?? now,
          decided_at: item.decided_at ?? null,
          finished_at: item.finished_at ?? null,
          run_id: item.run_id ?? null,
          output_summary: item.output_summary ?? "",
          error: item.error ?? null,
          ...item,
        }
        rows.push(record)
        return record
      })
      return { data: inserted, error: null }
    }

    if (pendingOp === "update") {
      const matched = rows.filter(matches)
      for (const r of matched) {
        Object.assign(r, pendingPayload)
      }
      return { data: matched, error: null }
    }

    let out = rows.filter(matches)
    if (orderSpec) {
      const { col, ascending } = orderSpec
      out = [...out].sort((a, b) => {
        const av = String(a[col] ?? "")
        const bv = String(b[col] ?? "")
        return ascending ? av.localeCompare(bv) : bv.localeCompare(av)
      })
    }
    if (typeof limitCount === "number") {
      out = out.slice(0, limitCount)
    }
    return { data: out, error: null }
  }

  const builder = {
    select() {
      return builder
    },
    eq(k, v) {
      eqFilters.push([k, v])
      return builder
    },
    like(k, pattern) {
      likeFilters.push([k, pattern])
      return builder
    },
    order(col, opts = {}) {
      orderSpec = { col, ascending: opts.ascending !== false }
      return builder
    },
    limit(n) {
      limitCount = n
      return builder
    },
    single() {
      const res = execute()
      if (!res.data || res.data.length === 0) {
        return Promise.resolve({ data: null, error: { message: "not found" } })
      }
      return Promise.resolve({ data: res.data[0], error: null })
    },
    maybeSingle() {
      const res = execute()
      return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error })
    },
    insert(payload) {
      pendingOp = "insert"
      pendingPayload = payload
      return builder
    },
    update(payload) {
      pendingOp = "update"
      pendingPayload = payload
      return builder
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected)
    },
  }

  return builder
}

const supabaseMock = {
  from(table) {
    return makeQuery(table)
  },
}

const testState = (globalThis.__landingSyncRouteTest = {
  ctx: null,
  ghConfig: {
    source: "workspace",
    token: "ghp_test",
    defaultRepo: null,
    githubLogin: "AcmeOrg",
  },
})

const stubs = {
  "@/lib/assistant-store": `
    export const assistantContext = async () => globalThis.__landingSyncRouteTest.ctx;
    export const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(s);
  `,
  "@/lib/github-connect-server": `
    export const resolveWorkspaceGithubRuntimeConfig = async () => globalThis.__landingSyncRouteTest.ghConfig;
  `,
  "@/lib/tenancy": `
    export const adminClient = () => ({});
    export async function loadWorkspaceState(supabase, workspaceId) {
      const [ws, projects, agents] = await Promise.all([
        supabase.from("workspaces").select("id, building, main_goal").eq("id", workspaceId).single(),
        supabase.from("projects").select("id, name, goal").eq("workspace_id", workspaceId).order("created_at"),
        supabase.from("agents").select("id, kind, display_name, role, runtime_agent").eq("workspace_id", workspaceId).order("created_at"),
      ]);
      const agentRows = (agents.data ?? []).map((a) => ({
        id: a.id,
        kind: a.kind,
        displayName: a.display_name,
        role: a.role,
        runtimeAgent: a.runtime_agent,
      }));
      const chief = agentRows.find((a) => a.kind === "chief_of_staff") ?? null;
      return {
        workspaceId,
        building: ws.data?.building ?? "",
        mainGoal: ws.data?.main_goal ?? "",
        projects: (projects.data ?? []).map((p) => ({ id: p.id, name: p.name, goal: p.goal })),
        agents: agentRows,
        chief: chief ? { id: chief.id, displayName: chief.displayName, role: chief.role, runtimeAgent: chief.runtimeAgent } : null,
      };
    }
  `,
}

function resolveTsUrl(base) {
  if (/\.[cm]?[jt]sx?$/.test(base.pathname)) {
    return base.href
  }
  for (const candidate of [
    new URL(base.href + ".ts"),
    new URL(base.href + ".tsx"),
    new URL(base.href + "/index.ts"),
  ]) {
    if (existsSync(fileURLToPath(candidate))) {
      return candidate.href
    }
  }
  return base.href + ".ts"
}

registerHooks({
  resolve(id, ctx, next) {
    if (id === "next/server") return next("next/server.js", ctx)
    if (stubs[id]) {
      return {
        url: "data:text/javascript," + encodeURIComponent(stubs[id]),
        shortCircuit: true,
      }
    }
    if (id.startsWith("@/")) {
      const base = new URL("../" + id.slice(2), import.meta.url)
      return next(resolveTsUrl(base), ctx)
    }
    if (
      (id.startsWith("./") || id.startsWith("../")) &&
      ctx.parentURL &&
      !ctx.parentURL.includes("/node_modules/") &&
      !/\.[cm]?[jt]sx?$/.test(id)
    ) {
      const base = new URL(id, ctx.parentURL)
      return next(resolveTsUrl(base), ctx)
    }
    return next(id, ctx)
  },
})

const { GET, POST } = await import("../app/api/projects/[name]/landing-sync/route.ts")

function routeUrl(name) {
  return `${ORIGIN}/api/projects/${encodeURIComponent(name)}/landing-sync`
}

function makeParams(name) {
  return { params: Promise.resolve({ name: encodeURIComponent(name) }) }
}

test("POST rejects mismatched or missing Origin with 403", async () => {
  resetDb()
  testState.ctx = {
    supabase: supabaseMock,
    userId: "user-1",
    workspaceId: "ws-1",
    isOwner: true,
  }

  const badOriginRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ productRepo: "AcmeOrg/dock-core" }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(badOriginRes.status, 403)

  const missingOriginRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ productRepo: "AcmeOrg/dock-core" }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(missingOriginRes.status, 403)
})

test("GET and POST return 401 when assistantContext() returns null", async () => {
  resetDb()
  testState.ctx = null

  const getRes = await GET(new Request(routeUrl("Dock-Core")), makeParams("Dock-Core"))
  assert.equal(getRes.status, 401)

  const postRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ productRepo: "AcmeOrg/dock-core" }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(postRes.status, 401)
})

test("POST returns 400 when productRepo is missing or targetPath has disallowed extension (.env)", async () => {
  resetDb()
  testState.ctx = {
    supabase: supabaseMock,
    userId: "user-1",
    workspaceId: "ws-1",
    isOwner: true,
  }

  const missingRepoRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ targetPath: "public/landing.html" }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(missingRepoRes.status, 400)

  const badExtRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        productRepo: "AcmeOrg/dock-core",
        targetPath: ".env",
      }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(badExtRes.status, 400)
  const badExtPayload = await badExtRes.json()
  assert.match(badExtPayload.error, /\.html, \.htm, or \.tsx/)
})

test("GET returns saved [landing:v1] binding strictly scoped to ctx.workspaceId and falls back cleanly", async () => {
  resetDb()
  testState.ctx = {
    supabase: supabaseMock,
    userId: "user-1",
    workspaceId: "ws-1",
    isOwner: true,
  }
  testState.ghConfig = {
    source: "workspace",
    token: "ghp_test",
    defaultRepo: null,
    githubLogin: "AcmeOrg",
  }

  // Insert a binding in ANOTHER workspace for a project with the same name ("Dock-Core")
  db.memory_items.push({
    id: randomUUID(),
    workspace_id: "ws-2",
    owner_id: "user-2",
    project_id: "proj-2",
    scope: "project",
    type: "fact",
    content: serializeLandingBindingToMemory({
      productRepo: "OtherTenant/secret-repo",
      landingRepo: "OtherTenant/secret-site",
      targetPath: "app/page.tsx",
      liveUrl: "https://other.example.com/",
    }),
    updated_at: "2026-12-17T01:00:00.000Z",
  })

  // Before ws-1 saves anything, ws-1 must NOT see ws-2's binding and gets githubLogin/projectName fallback
  const emptyGet = await GET(new Request(routeUrl("dock-core")), makeParams("dock-core"))
  assert.equal(emptyGet.status, 200)
  const emptyBody = await emptyGet.json()
  assert.equal(emptyBody.projectId, "proj-1")
  assert.equal(emptyBody.binding, null)
  assert.deepEqual(emptyBody.defaults, {
    productRepo: "AcmeOrg/dock-core",
    landingRepo: "AcmeOrg/dock-core",
    targetPath: "public/landing.html",
    liveUrl: null,
  })

  // Save a binding for ws-1 / proj-1
  const ws1Binding = {
    productRepo: "AcmeOrg/dock-core",
    landingRepo: "AcmeOrg/dock-marketing",
    targetPath: "app/landing/page.tsx",
    liveUrl: "https://dock.acme.example/",
  }
  db.memory_items.push({
    id: randomUUID(),
    workspace_id: "ws-1",
    owner_id: "user-1",
    project_id: "proj-1",
    scope: "project",
    type: "fact",
    content: serializeLandingBindingToMemory(ws1Binding),
    updated_at: "2026-12-17T02:00:00.000Z",
  })

  const savedGet = await GET(new Request(routeUrl("Dock-Core")), makeParams("Dock-Core"))
  assert.equal(savedGet.status, 200)
  const savedBody = await savedGet.json()
  assert.equal(savedBody.projectId, "proj-1")
  assert.deepEqual(savedBody.binding, ws1Binding)
  assert.deepEqual(savedBody.defaults, ws1Binding)
})

test("POST updates [landing:v1] in place on existing project, never auto-creates projects when unmatched, and stages a $0 proposed 2-wave Builder -> Designer brief", async () => {
  resetDb()
  testState.ctx = {
    supabase: supabaseMock,
    userId: "user-1",
    workspaceId: "ws-1",
    isOwner: true,
  }

  // First POST on existing project (matched case-insensitively)
  const firstRes = await POST(
    new Request(routeUrl("dock-core"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        productRepo: "AcmeOrg/dock-core",
        landingRepo: "AcmeOrg/dock-site",
        targetPath: "public/landing.html",
        liveUrl: "https://acme.example.com",
        releaseSummary: "Shipped x402 autonomous checkout and artifact previews",
      }),
    }),
    makeParams("dock-core"),
  )
  const firstJson = await firstRes.json()
  assert.equal(firstRes.status, 201, JSON.stringify(firstJson))
  assert.equal(firstJson.ok, true)
  assert.equal(firstJson.projectId, "proj-1")
  assert.ok(firstJson.briefId)

  const ws1MemAfterFirst = db.memory_items.filter(
    (m) => m.workspace_id === "ws-1" && m.project_id === "proj-1" && m.content.startsWith("[landing:v1]"),
  )
  assert.equal(ws1MemAfterFirst.length, 1)
  const initialMemoryId = ws1MemAfterFirst[0].id

  // Second POST on the same project updates in place (zero duplicate memory_items rows)
  const secondRes = await POST(
    new Request(routeUrl("Dock-Core"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        productRepo: "AcmeOrg/dock-core",
        landingRepo: "AcmeOrg/dock-site-v2",
        targetPath: "app/page.tsx",
        liveUrl: "https://v2.acme.example.com/",
        releaseSummary: "Added multi-repo landing sync",
      }),
    }),
    makeParams("Dock-Core"),
  )
  assert.equal(secondRes.status, 201)
  const secondJson = await secondRes.json()
  assert.equal(secondJson.binding.landingRepo, "AcmeOrg/dock-site-v2")
  assert.equal(secondJson.binding.targetPath, "app/page.tsx")

  const ws1MemAfterSecond = db.memory_items.filter(
    (m) => m.workspace_id === "ws-1" && m.project_id === "proj-1" && m.content.startsWith("[landing:v1]"),
  )
  assert.equal(ws1MemAfterSecond.length, 1, "must update [landing:v1] in place without duplicate rows")
  assert.equal(ws1MemAfterSecond[0].id, initialMemoryId)
  assert.match(ws1MemAfterSecond[0].content, /dock-site-v2/)

  // Verify the staged brief is $0-spent (`proposed`, 0 task_runs) with 2-wave Builder -> Designer DAG
  const createdBrief = db.project_briefs.find((b) => b.id === secondJson.briefId)
  assert.ok(createdBrief)
  assert.equal(createdBrief.state, "proposed")
  assert.equal(createdBrief.budget_cents, 40)
  assert.equal(createdBrief.project_id, "proj-1")
  assert.ok(createdBrief.conversation_id)
  assert.equal(db.task_runs.length, 0, "0 runs queued until owner approves brief ($0 spent)")
  assert.equal(createdBrief.assignments.length, 2)
  assert.equal(createdBrief.assignments[0].agentKey, "builder")
  assert.equal(createdBrief.assignments[0].id, "s1")
  assert.equal(createdBrief.assignments[1].agentKey, "designer")
  assert.equal(createdBrief.assignments[1].id, "s2")
  assert.deepEqual(createdBrief.assignments[1].dependsOn, ["s1"])
  assert.deepEqual(createdBrief.assignments[1].landingBinding, secondJson.binding)

  // Unmatched project name: NEVER auto-creates unbounded `projects` rows or orphan `memory_items`
  const projectCountBefore = db.projects.length
  const memCountBefore = db.memory_items.length

  const unmatchedRes = await POST(
    new Request(routeUrl("ephemeral-untracked-repo"), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        productRepo: "AcmeOrg/ephemeral-untracked-repo",
      }),
    }),
    makeParams("ephemeral-untracked-repo"),
  )
  assert.equal(unmatchedRes.status, 201)
  const unmatchedJson = await unmatchedRes.json()
  assert.equal(unmatchedJson.projectId, null)
  assert.equal(db.projects.length, projectCountBefore, "must never auto-create projects rows")
  assert.equal(db.memory_items.length, memCountBefore, "must not insert project memory_items without project.id")

  const unmatchedBrief = db.project_briefs.find((b) => b.id === unmatchedJson.briefId)
  assert.ok(unmatchedBrief)
  assert.equal(unmatchedBrief.project_id, null)
  assert.equal(unmatchedBrief.conversation_id, null)
  assert.equal(unmatchedBrief.state, "proposed")
  assert.equal(unmatchedBrief.assignments[0].agentKey, "builder")
  assert.deepEqual(unmatchedBrief.assignments[1].dependsOn, ["s1"])
})
