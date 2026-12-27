import { createHash } from "node:crypto"
import { turnKey } from "./chief-turn.ts"

/** Direct Chief only. No route imports this module. The caller must independently
 * authenticate the current enrollment and read a protected, committed receipt.
 * Structural agreement cannot establish either of those facts. */
export type DirectBindingV1 = Readonly<{
  workspace_id: string
  owner_id: string
  connection_id: string
  generation: string
  link_ref: string
  run_id: string
  client_message_id: string
}>

export type DirectAcceptanceV1 = DirectBindingV1 & {
  receipt_version: 1
  agent_key: "vic"
  fingerprint: string
}

type Outcome =
  | { status: null; result_saved: false }
  | { status: "succeeded"; result_saved: boolean }
  | { status: "failed" | "cancelled"; result_saved: false }

// This is a narrow projection from protected storage, never an ACK, ordinary
// task row or webhook. result_saved requires a committed, nonblank output.
export type DirectRecordV1 = DirectAcceptanceV1 & Outcome & {
  actor_kind: "connector"
  acting_as: string
  actor_ref: null
  project_id: null
  brief_id: null
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const hex = /^[0-9a-f]{64}$/

/** null means no proof. An acceptance without an event is distinct from that. */
export function projectDirectReceiptV1(expected: DirectBindingV1, message: string, row: DirectRecordV1 | null) {
  if (!row || !expected || typeof message !== "string") return null
  const prompt = message.trim()
  if (!prompt || prompt.length > 8000) return null
  const { workspace_id, owner_id, connection_id, generation, link_ref, run_id, client_message_id } = expected
  if (![workspace_id, owner_id, connection_id, generation, run_id].every(id => typeof id === "string" && uuid.test(id))
    || typeof link_ref !== "string" || link_ref !== link_ref.trim() || link_ref.length < 16 || link_ref.length > 128
    || typeof client_message_id !== "string" || !hex.test(client_message_id)) return null

  const acceptance: DirectAcceptanceV1 = {
    receipt_version: 1, run_id, client_message_id, agent_key: "vic",
    fingerprint: createHash("sha256").update(prompt).digest("hex"),
    generation, owner_id, connection_id, workspace_id, link_ref,
  }
  for (const key of Object.keys(acceptance) as (keyof DirectAcceptanceV1)[]) {
    if (row[key] !== acceptance[key]) return null
  }
  if (row.actor_kind !== "connector" || row.acting_as !== owner_id || row.actor_ref !== null
    || row.project_id !== null || row.brief_id !== null) return null

  const { status, result_saved } = row
  if (typeof result_saved !== "boolean" || (result_saved && status !== "succeeded")) return null
  if (status === null) return { acceptance, event: null } as const
  if (status !== "succeeded" && status !== "failed" && status !== "cancelled") return null
  const event = {
    event_id: turnKey("response", "direct-terminal-v1", workspace_id, connection_id, link_ref, run_id, "1"),
    type: "run.update", link_ref, workspace_id,
    data: { receipt_version: 1, run_id, sequence: 1, status, result_saved },
  } as const
  return { acceptance, event } as const
}
