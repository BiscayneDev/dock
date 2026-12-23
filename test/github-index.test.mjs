import test from "node:test"
import assert from "node:assert/strict"
import { initialProgress, runBatch, safeText } from "../lib/github-index.ts"
import { buildDocFields } from "../lib/knowledge-store.ts"

const repo = id => ({ id, full_name: `owner/project-${id}`, description: "A repo", default_branch: "main" })
const blob = text => Response.json({ content: Buffer.from(text).toString("base64"), encoding: "base64" })
const entry = path => ({ path, mode: "100644", size: 40, sha: path })

test("resumes a saved queue, follows pagination on GitHub only, and writes stable OKF ids", async t => {
  const urls = []
  const saved = []
  const save = spec => saved.push(buildDocFields(spec))
  t.mock.method(globalThis, "fetch", async (url, init) => {
    urls.push(url)
    assert.equal(init.headers.Authorization, "Bearer stub")
    if (url.endsWith("&page=1")) return Response.json([1,2,3,4,5].map(repo), { headers: { Link: '<https://example.org/>; rel="next"' } })
    if (url.endsWith("&page=2")) return Response.json([repo(6)])
    if (url.endsWith("/trees/docs")) return Response.json({ tree: [entry("architecture.md")] })
    if (url.includes("/git/trees/")) return Response.json({ tree: [
      entry(".env"), entry("package.json"), entry("README.md"), entry("secrets.pem"),
      { path: "docs", mode: "040000", sha: "docs" },
    ] })
    if (url.endsWith("/blobs/README.md")) return blob("Welcome")
    if (url.endsWith("/blobs/package.json")) return blob(JSON.stringify({name:"lib",scripts:{run:"hidden body"}}))
    if (url.endsWith("/blobs/architecture.md")) return blob("Design principles")
    throw Error("Unexpected request")
  })
  const state = initialProgress()
  await runBatch("stub", state, save)
  assert.equal(state.queue.length, 1)
  assert.equal(state.indexed, 4)
  const copy = JSON.parse(JSON.stringify(state))
  await runBatch("stub", copy, save)
  await runBatch("stub", copy, save)
  assert.deepEqual(copy, { page:null, indexed:6, failed:0, queue:[] })
  assert.deepEqual(saved.map(doc=>doc.doc_id).sort(), [1,2,3,4,5,6].map(id=>`repo/github-${id}/overview`))
  assert.match(saved[0].body, /lib[\s\S]*Welcome[\s\S]*Design principles/)
  assert.doesNotMatch(saved[0].body, /hidden body/)
  assert.ok(urls.every(url => url.startsWith("https://api.github.com/") && !/\.env|pem/.test(url)))
})

test("rate limit preserves cursor and failed writes count independently", async t => {
  const state = initialProgress()
  let throttled = true
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/user/repos")) return Response.json([repo(1),repo(2)])
    if (throttled) return new Response("", { status: 403, headers: { "retry-after": "120" } })
    return new Response("", { status: 409 })
  })
  const before = Date.now()
  const retry = await runBatch("stub", state, () => {})
  assert.ok(retry >= before + 120_000)
  assert.equal(state.queue.length, 2)
  throttled = false
  await runBatch("stub", state, doc => { if (doc.docId.includes("-2/")) throw Error("write failed") })
  assert.deepEqual(state, { page:null, indexed:1, failed:1, queue:[] })
})

test("ignores symlinks, oversized blobs and suspicious documentation", async t => {
  const calls = []
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url)
    if (url.includes("/user/repos")) return Response.json([{ ...repo(1), description: "token=example" }])
    return Response.json({ tree: [{ ...entry("README.md"), mode:"120000" }, { ...entry("package.json"), size:1e7 }] })
  })
  let body
  await runBatch("stub", initialProgress(), doc => { body = doc.body })
  assert.doesNotMatch(body, /example/)
  assert.equal(calls.length, 2)
  for (const text of ["-----BEGIN OPENSSH PRIVATE KEY-----", "api_key: value", "github_pat_fake", "Bearer fake"]) {
    assert.equal(safeText(text), "")
  }
})

test("expired authentication stops discovery without returning upstream details", async t => {
  const state = initialProgress()
  t.mock.method(globalThis, "fetch", async () => new Response("sensitive", {status:401}))
  await runBatch("stub", state, () => {})
  assert.match(state.error, /Reconnect/)
  assert.doesNotMatch(state.error, /sensitive/)
})

test("rejects a stale or non-owner scope before accessing the connector or queue", async () => {
  const { githubIndex } = await import("../lib/github-index-server.ts")
  const admin = {
    from(table) { assert.equal(table, "workspaces"); return this },
    select() { return this },
    eq() { return this },
    maybeSingle() { return {data: {owner_id:"new-owner"}} },
  }
  for (const action of ["read","start","continue"]) {
    const result = await githubIndex(admin, {ownerId:"former-owner", workspaceId:"workspace"}, action)
    assert.equal(result.forbidden, true)
  }
})
