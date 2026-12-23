import type { SupabaseClient } from "@supabase/supabase-js"
import type { TaskRun } from "../queue"
import { bind, type Receipt } from "./blueprint"
import { artifactHash } from "../decisions"

// Deliberately no HTTP enrollment or production adapter. The test harness must supply
// the specific disposable client and a trusted, independently scoped stage adapter.
export type StageOutput = Pick<Receipt, "evidence" | "model" | "checks" | "critique"> & {
  cents: number | null
  meter?: { model: string | null; costUsd: number | null; status: number | null }[]
}
type Adapter = {
  transactions?: SupabaseClient
  engine?: "nanocode-ts/405c3b6"
  owner: string
  workspace: string
  snapshot: string
  prompt: string
  capabilities: Parameters<typeof bind>[0]["capabilities"]
  estimate(stage: Receipt["stage"]): number
  perform(stage: Receipt["stage"], revision: number, context: {
    binding: string; previous: string; remainingCents: number
    record?: (op: "reserve" | "price" | "checkpoint", data: Record<string, unknown>) => Promise<void>
  }): StageOutput | Promise<StageOutput>
}
const adapters = new WeakMap<SupabaseClient, Adapter>()
export function registerPilot(db: SupabaseClient, adapter: Adapter) {
  if (process.env.NODE_ENV !== "test" || process.env.DOCK_BUILDER_REPLAY !== "1") throw Error("Pilot disabled")
  adapters.set(db, adapter)
}

export function pilotContext(db: SupabaseClient, run: Pick<TaskRun, "id" | "ownerId" | "workspaceId" | "actorKind" | "actingAs" | "agentKey" | "target" | "payload" | "budgetCents">) {
  const adapter = adapters.get(db)
  if (process.env.NODE_ENV !== "test" || process.env.DOCK_BUILDER_REPLAY !== "1" || !adapter ||
      run.ownerId !== adapter.owner || run.workspaceId !== adapter.workspace || run.actorKind !== "owner" ||
      run.actingAs !== run.ownerId || run.agentKey !== "builder" || run.target !== "cloud" ||
      artifactHash(run.payload) !== artifactHash({ builderPilot: true, prompt: adapter.prompt }))
    throw Error("Invalid or disabled Builder pilot")
  const scope = bind({ owner: run.ownerId, workspace: run.workspaceId, run: run.id,
    initialCommit: adapter.snapshot, capabilities: adapter.capabilities, budgetCents: run.budgetCents })
  return { adapter, scope, pin: artifactHash({ scope, payload: run.payload, engine: adapter.engine, rpc: adapter.transactions ? 2 : undefined }) }
}

export async function writePilot(context: ReturnType<typeof pilotContext>, op: string, body: Record<string, unknown>) {
  const { scope, pin, adapter } = context
  if (!adapter.transactions) throw Error("Missing transaction client")
  const { data, error } = await adapter.transactions.rpc("builder_write_v1", {
    p_run: scope.run, p_owner: scope.owner, p_workspace: scope.workspace, p_pin: pin, p_op: op, p_body: body,
  })
  if (error || !data) throw Error("Builder transaction refused: " + op)
  return data
}
