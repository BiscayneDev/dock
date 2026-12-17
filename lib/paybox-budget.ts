import type { SupabaseClient } from "@supabase/supabase-js"

// USDC amounts cross the RPC boundary as integer strings, never floating point.
// scopeHash is constructed by the host from the fixed operation and recipient.
type Scope = {
  workspaceId: string
  connectionId: string
  agentKey: string
  scopeHash: string
  network: "mainnet" | "devnet"
  walletAddress: string
}
export type PayboxAuthorization = Scope & {
  capAtomic: string
  perCallAtomic: string
  expiresAt: string
}
export type PayboxGrant = PayboxAuthorization & {
  id: string
  active: boolean
  reservedAtomic: string
  heldAtomic: string
  spentAtomic: string
}
type Operation = { workspaceId: string; runId: string; requestHash: string }
export type PayboxReservation = Operation & Scope & { ownerId: string; amountAtomic: string }
type Claim = { state: "reserved" | "held" | "settled" | "blocked"; fresh: boolean }

async function rpc(client: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error("PayBox budget unavailable or denied")
  return data
}

function amount(value: string) {
  if (typeof value !== "string" || !/^[1-9]\d{0,14}$/.test(value)) throw new Error("Invalid USDC units")
  return value
}

function scope(input: Scope) {
  return {
    p_workspace: input.workspaceId, p_agent: input.agentKey, p_scope: input.scopeHash,
    p_network: input.network, p_connection: input.connectionId, p_wallet: input.walletAddress,
  }
}

export async function authorizePayboxBudget(session: SupabaseClient, input: PayboxAuthorization) {
  const ok = await rpc(session, "authorize_paybox_budget", {
    ...scope(input), p_cap: amount(input.capAtomic), p_per_call: amount(input.perCallAtomic),
    p_expires: input.expiresAt,
  })
  if (ok !== true) throw new Error("PayBox authorization failed")
}

export async function revokePayboxBudget(session: SupabaseClient, { workspaceId }: { workspaceId: string }) {
  const ok = await rpc(session, "revoke_paybox_budget", { p_workspace: workspaceId })
  if (ok !== true) throw new Error("PayBox revocation failed")
}

export async function readPayboxBudget(session: SupabaseClient, { workspaceId }: { workspaceId: string }): Promise<PayboxGrant | null> {
  return rpc(session, "read_paybox_budget", { p_workspace: workspaceId })
}

export function payboxBudget(admin: SupabaseClient) {
  async function claim(input: PayboxReservation, send: boolean): Promise<Claim> {
    const result = await rpc(admin, "claim_paybox_budget", {
      ...scope(input), p_owner: input.ownerId, p_run: input.runId, p_request: input.requestHash,
      p_amount: amount(input.amountAtomic), p_send: send,
    })
    if (!result || typeof result.fresh !== "boolean" || !["reserved", "held", "settled", "blocked"].includes(result.state) ||
      (result.fresh && result.state !== (send ? "held" : "reserved"))) throw new Error("Invalid PayBox claim")
    return result
  }
  async function record(op: Operation, receipt: string | null) {
    const ok = await rpc(admin, "record_paybox_budget", {
      p_workspace: op.workspaceId, p_run: op.runId, p_request: op.requestHash, p_receipt: receipt,
    })
    if (ok !== true) throw new Error("PayBox reconciliation failed")
  }
  return {
    reserve: (input: PayboxReservation) => claim(input, false),
    // A successful recheck is single use. A lost reply stays held until reconciled.
    async recheck(input: PayboxReservation) {
      const result = await claim(input, true)
      if (!result.fresh || result.state !== "held") throw new Error("PayBox submission already claimed")
    },
    // Before recheck a failed attempt is permanently blocked. After it, funds stay held.
    hold: (op: Operation) => record(op, null),
    async finalize(op: Operation & { receiptHash: string }) {
      if (typeof op.receiptHash !== "string" || !/^[0-9a-f]{64}$/.test(op.receiptHash)) throw new Error("Invalid receipt")
      await record(op, op.receiptHash)
    },
  }
}
