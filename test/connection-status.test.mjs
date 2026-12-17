import { registerHooks } from "node:module"
import { test } from "node:test"
import assert from "node:assert/strict"

const stub = `
  export const adminClient = () => ({})
  export const assistantContext = () => ({ workspaceId: "w", supabase: {} })
  export const connectionView = async () => ({ connected: false })
  export const getGithubConnectionView = connectionView, getGoogleConnectionView = connectionView, connectionStatus = connectionView
  export const getWorkspacePayboxView = async () => globalThis.wallet
  export const getCommerceConnectionView = async () => globalThis.commerce
`
registerHooks({
  resolve(name, ctx, next) {
    if (name === "next/server") return next("next/server.js", ctx)
    if (name.startsWith("@/lib/")) return { url:"data:text/javascript," + encodeURIComponent(stub), shortCircuit:true }
    return next(name, ctx)
  },
})
const { GET } = await import("../app/api/settings/status/route.ts")

test("assistant links open the correct settings flow and receiving payments never implies PayBox access", async () => {
  for (const connected of [false, true]) {
    globalThis.wallet = { connected, walletAddress: connected ? "wallet" : null }
    globalThis.commerce = { connected: !connected, solanaUsdcAddress:"merchant" }
    const apps = await (await GET()).json()
    assert.equal(apps.length, 6)
    for (const app of apps) {
      assert.equal(app.connectUrl, "/settings?connect=" + app.id)
      assert.equal(app.manageUrl, app.connectUrl)
    }
    const paybox = apps.find(a => a.id === "paybox")
    assert.equal(paybox.connected, connected)
    assert.equal(paybox.walletAddress, globalThis.wallet.walletAddress)
    assert.equal(apps.find(a => a.id === "commerce").connected, !connected)
  }
})
