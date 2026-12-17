// From the Inference checkout, run node --import tsx ../dock/scripts/verify-inference-identity.mjs
// Uses a fake database and the in-process gateway. No credentials or listener required.
import { randomBytes } from "node:crypto"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { previewRoute } from "../lib/route-preview.ts"
import { routeKeyForWorkspace, resolveRuntimeShipyardKey } from "../lib/shipyard-connect-server.ts"
import { encryptSecret } from "../lib/shipyard-connect.ts"

const load = file => import(pathToFileURL(resolve(file)).href)
const { createGatewayApp, MemoryApiKeyStore } = await load("src/gateway/index.ts")
const { candidate, mockProvider, model } = await load("test/helpers.ts")
const keyStore = new MemoryApiKeyStore()
const env = { SHIPYARD_CONNECT_ENC_KEY: randomBytes(32).toString("base64"), SHIPYARD_ROUTE_KEY: "unused-instance" }
const sealed = new Map()
const observed = []
const provider = mockProvider(() => { throw Error("unexpected generation") })
const app = createGatewayApp({
  keyStore,
  autoTier(params) {
    const { tenantId, projectId, apiKeyId } = params.metadata
    observed.push([tenantId, projectId, apiKeyId])
    return "economy"
  },
  candidates: [candidate("eco", provider, [
    model("eco-m", { tier: "economy", inputCostPerMTok: 1, outputCostPerMTok: 4 }),
  ])],
})
const admin = {
  from(table) {
    assert.equal(table, "workspace_shipyard_connections")
    let id
    return {
      select() { return this },
      eq(field, value) { assert.equal(field, "workspace_id"); id = value; return this },
      is(field, value) { assert.equal(field, "revoked_at"); assert.equal(value, null); return this },
      maybeSingle() { return { data: { encrypted_key: sealed.get(id) }, error: null } },
    }
  },
}
const preview = key => previewRoute([{ role: "user", content: "same synthetic prompt" }], {
  key, env: {}, fetchImpl: (url, init) => app.request(new URL(url).pathname, init),
})
const accounts = new Map()
for (const id of ["alpha", "beta"]) {
  const issued = await keyStore.issue({ tenantId: id, projectId: "project-" + id }, 1)
  accounts.set(id, issued)
  sealed.set(id, encryptSecret(issued.key, env.SHIPYARD_CONNECT_ENC_KEY))
}
for (const [id, issued] of accounts) {
  const route = await routeKeyForWorkspace(admin, id, env)
  assert.equal(route.source, "connection")
  const runtime = await resolveRuntimeShipyardKey(admin, { workspaceId: id }, env)
  assert(runtime.source === "connection" && runtime.key === route.key)
  const result = await preview(route.key)
  assert.equal(result.route?.model, "eco-m")
  assert.deepEqual(observed.at(-1), [id, "project-" + id, issued.account.userId])
}
await keyStore.revoke(accounts.get("alpha").key)
assert.equal((await preview((await routeKeyForWorkspace(admin, "alpha", env)).key)).reason, "unauthorized")
assert.equal(observed.length, 2)
assert.equal(provider.calls.length, 0)
console.log("Two workspace identities verified. Revoked key denied. Zero generations.")
