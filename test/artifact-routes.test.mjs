import { registerHooks } from "node:module"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

// Exercise route + store together, replacing only auth, PostgREST and inference.
const state = (globalThis.artifactTest = { calls: 0 })
const stubs = {
  "@/lib/assistant-store": `export const assistantContext=async()=>globalThis.artifactTest.ctx; export const isUuid=s=>/^[a-f0-9-]{36}$/.test(s)`,
  "@/lib/revise-artifact": `export async function reviseArtifact(ctx,html,note){globalThis.artifactTest.calls++; return html.replace('First',note)}`,
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/lib/")) return next(new URL("../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
const { GET, POST } = await import("../app/api/inbox/artifacts/[id]/route.ts")
const { GET: list } = await import("../app/api/inbox/artifacts/route.ts")
const id = randomUUID(),
  params = { params: Promise.resolve({ id }) },
  origin = "https://dock.test"
const url = origin + "/api/inbox/artifacts/" + id
const post = (version, note) =>
  POST(
    new Request(url, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ version, note }),
    }),
    params,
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
        conversations: { project_id: null },
        artifact: r.meta.artifactId,
        project: r.meta.projectId,
        version: r.meta.artifactVersion,
        note: r.meta.artifactNote,
        title: r.meta.artifactTitle,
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
  assert.equal(latest.html, `<main>${latest.history[0].note}</main>`)
  assert.equal((await (await GET(new Request(url + "?version=1"), params)).json()).html, "<main>First</main>")
  assert.equal((await post(1, "Late")).status, 409)
  state.ctx.userId = "other"
  assert.equal((await GET(new Request(url), params)).status, 404)
})
