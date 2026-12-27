// No cloud services. Actual AI SDK stream, Chief tools, stores, local PostgREST,
// PostgreSQL and RLS. Only the provider, identity and unrelated integrations are fakes.
import { mkdtempSync, rmSync } from "node:fs"
import { registerHooks } from "node:module"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, workspace, owner } from "./chief-fixture.mjs"

const fixture = globalThis.chiefStreamFixture = { calls: 0, workspace }
const stubs = {
  "next/server": "export const after = () => {}, NextResponse = Response",
  "@/lib/revise-artifact": "export const reviseArtifact = (...args) => globalThis.chiefStreamFixture.revise(...args)",
  "@/lib/tenancy": `
    export const sessionClient = async () => globalThis.chiefStreamFixture.client
    export const currentUser = async () => ({id:"${owner}"})
    export const resolveUserWorkspace = async () => ({workspaceId:globalThis.chiefStreamFixture.workspace,role:globalThis.chiefStreamFixture.role ?? "owner"})
    export const adminClient = () => null, CHIEF_RUNTIME_AGENT = 'vic'
  `,
  "@/lib/inference": `
    export const inferenceStream = opts => globalThis.chiefStreamFixture.infer(opts)
    export const resolveModelRef = () => null, resolveModel = () => null, collectRunTelemetry = () => null
    export const parseModelRef = null, listConfiguredProviders = null, buildModel = null
  `,
  "@/lib/conversations": `
    export { summarize } from "${new URL("../../lib/conversations.ts",import.meta.url).href}"
    export const createConversation=null, deleteConversation=null, updateConversation=null, appendEvent=null, appendMessage=null, ensureConversation=null, finishRun=null, startRun=null,
      listConversations=async()=>[], getConversation=async()=>null
  `,
  "@/lib/shipyard-connect-server": "export const resolveRuntimeShipyardKey = async () => null, inferenceOrigin = null",
  "@/lib/queue": 'export const getRun = null, ensureTerminalEvent = null, enqueueRun = () => { throw Error("Unexpected work before approval") }',
  "@/lib/runtime": 'export const runtime = {name:"fixture"}',
  "@/lib/memory": "export const recordTurn = () => {}",
  "@/lib/onboarding-server": "export const chiefSystemPrompt = async () => null",
  "@/lib/beacon-server": "export const prepareBeacon = async () => null",
  "@/lib/knowledge-store": "export const supabaseKnowledgeRepo = null",
  "@/lib/commerce-rail-server": `
    export const loadActiveCommerceRow=async (...a)=>globalThis.chiefStreamFixture.wallet(...a),
      loadWorkspaceVenturePnl=null, stageCommerceProposalDecision=async a=>globalThis.chiefStreamFixture.stage(a)
  `,
  "./tinker/automation.ts": "export const writeProgress=async (...a)=>globalThis.chiefStreamFixture.update(...a)",
  "@/lib/worker-tools": "export const executePublicWebSearch=(...args)=>globalThis.chiefStreamFixture.search(...args)",
  "@/lib/creator-permissions-server": "export const resolveCreatorPermissions=null",
}
registerHooks({
  resolve(id, ctx, next) {
    if (stubs[id]) return { url: "data:text/javascript," + encodeURIComponent(stubs[id]), shortCircuit: true }
    if (id.startsWith("@/")) return next(new URL("../../" + id.slice(2) + ".ts", import.meta.url).href, ctx)
    return next(id, ctx)
  },
})
const { POST } = await import("../../app/api/chat/stream/route.ts")
const store = await import("../../lib/assistant-store.ts")
const { detailForUser } = await import("../../lib/assistant-api.ts")

export async function startChief(t) {
  const directory = mkdtempSync("/tmp/chief-stream-")
  const pg = await cluster(directory, t)
  const { db, session } = await startPostgrest(pg, t, async client => {
    await prepare(client)
    await client.query(`
      alter table agents add workspace_id uuid, add runtime_agent text, add display_name text, add kind text;
      grant select on agents to authenticated;
      insert into agents values (gen_random_uuid(),'${workspace}','vic','Chief','chief_of_staff'),
                                (gen_random_uuid(),'${workspace}','growth','Growth','specialist');
    `)
  })
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return bindChief({db,session})
}

// Share one loopback database with the approval runner in desktop acceptance tests.
export async function bindChief({db,session}) {
  process.env.VERCEL = "1" // disable file shadows
  delete process.env.SHIPYARD_INFERENCE_URL
  const reconnect = async () => {
    fixture.client = session("authenticated", owner)
    return store.assistantContext()
  }
  const ctx = await reconnect()
  return {fixture,session,store,detailForUser,POST,db,reconnect,ctx}
}
