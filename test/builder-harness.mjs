import { createRequire } from "node:module"
import { build } from "../scripts/agency/node_modules/esbuild/lib/main.js"
process.env.NODE_ENV = "test"
process.env.DOCK_BUILDER_REPLAY = "1"
// Bundle actual Next handler and worker together. Stub unrelated adapters and the session.
// Any unexpected model/tool call fails locally. No service client is constructed.
const bundle = await build({
  stdin: { resolveDir: new URL("../", import.meta.url).pathname, contents: `
    export { enqueueRun, decideApproval } from "./lib/queue"
    export { executeQueuedRunById, runTick } from "./lib/worker"
    export { reconcilePilot } from "./lib/factory/worker"
    export { registerPilot } from "./lib/factory/pilot"
    export { PATCH } from "./app/api/decisions/[id]/route"
    export { setContext } from "@/lib/assistant-store"
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  plugins: [{ name: "offline", setup(builder) {
    builder.onResolve({ filter: /^(@\/lib\/|@supabase\/|ai$|@ai-sdk\/)/ }, ({ path }) => {
      if (/^@\/lib\/(queue|task-runs|agent-mode|critic-gate|decisions|factory\/worker)$/.test(path)) return
      return { path: "stub", namespace: "offline" }
    })
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: `
      let ctx
      module.exports = new Proxy({
        setContext: value => { ctx = value }, assistantContext: async () => ctx,
        isUuid: value => /^[0-9a-f-]{36}$/.test(value), adminClient: () => ctx.supabase,
        loadRunCritiqueForApproval: async () => ({ critique: null, loadError: false }),
        isGithubProposalArtifactRef: () => false, isCommerceProposalArtifactRef: () => false,
        connectorApprovalParked: async () => {}, connectorRunFinished: async () => {}
      }, { get(target, key) {
        if (key === "__esModule") return true
        return target[key] ?? (() => { throw Error("Unexpected adapter " + String(key)) })
      } })
    ` }))
  } }],
})
const mod = { exports: {} }
new Function("module", "require", bundle.outputFiles[0].text)(mod, createRequire(import.meta.url))
export const api = mod.exports
