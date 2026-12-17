import { credsFromToken } from "@paybox-sh/sdk"
import { Keypair } from "@solana/web3.js"
import { payboxOwner } from "../../../../lib/paybox-owner.ts"
import { adminClient } from "../../../../lib/tenancy.ts"
import { loadRoster } from "../../../../lib/briefs-store.ts"
import { CALL_UNITS, inferenceScope } from "../../../../lib/payment-egress-pure.ts"
import { authorizePayboxBudget, readPayboxBudget, revokePayboxBudget } from "../../../../lib/paybox-budget.ts"
import { payboxApiBase } from "../../../../lib/paybox-connect.ts"
import {
  listPayboxCredentialsForToken, loadWorkspacePayboxSecrets, updateWorkspacePayboxBundle,
} from "../../../../lib/paybox-workspace-server.ts"

export const dynamic = "force-dynamic"

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } })
}

const denied = () => reply({ error: "Owner approval required" }, 403)
const unavailable = () => reply({ error: "PayBox budget unavailable" }, 503)
const invalid = () => reply({ error: "Invalid approval details" }, 400)
const changed = () => reply({ error: "Reload wallet and budget" }, 409)

// The SDK accepts hex strings of arbitrary length. Its Ed25519 signer needs
// a 32-byte seed and the matching public key. Never send a test signature.
function validKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length > 2048 || !/^pbxk1\.[A-Za-z0-9_-]+=*$/.test(key)) return false
  try {
    const { apiPrivHex, apiPubHex } = credsFromToken(key)
    if (!/^(0x)?[\da-fA-F]{64}$/.test(apiPrivHex)) return false
    const pair = Keypair.fromSeed(Buffer.from(apiPrivHex.replace(/^0x/, ""), "hex"))
    return pair.publicKey.toBuffer().toString("hex") === apiPubHex.toLowerCase().replace(/^0x/, "")
  } catch { return false }
}

type Owner = NonNullable<Awaited<ReturnType<typeof payboxOwner>>>

async function roster(ctx: Owner) {
  const agents = await loadRoster(ctx.supabase, ctx.workspaceId)
  return agents.filter(a => a.key && a.key.trim() === a.key && a.key.length <= 64 &&
    agents.filter(b => b.key === a.key).length === 1).map(a => ({ key: a.key, name: a.displayName }))
}

async function wallet(ctx: Owner) {
  const row = await loadWorkspacePayboxSecrets(adminClient(), ctx)
  const base = payboxApiBase()
  if (!row || row.ownerId !== ctx.userId || row.network !== "mainnet" || !row.walletAddress ||
      !row.walletCredentialId || !row.oauth.accessToken || !base.startsWith("https://") ||
      new URL(base).origin !== base || row.oauth.resource !== base + "/mcp") return null
  return row
}

export async function GET() {
  try {
    const ctx = await payboxOwner()
    if (!ctx) return denied()
    const [agents, grant, row] = await Promise.all([roster(ctx), readPayboxBudget(ctx.supabase, ctx), wallet(ctx)])
    return reply({ agents, grant, walletAddress: row?.walletAddress ?? null,
      connectionId: row?.rowId ?? null, signerReady: validKey(row?.signingKey) })
  } catch { return unavailable() }
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return denied()
  try {
    const ctx = await payboxOwner()
    if (!ctx) return denied()
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return invalid()
    const input = await request.json().catch(() => null)
    if (!input || Object.keys(input).some(k => !["connectionId","agentKey","calls","days","signingKey"].includes(k))) return invalid()
    const { connectionId, agentKey, calls, days, signingKey } = input
    if (!Number.isInteger(calls) || calls < 1 || calls > 1000 || ![1,7,30].includes(days) ||
        typeof connectionId !== "string" || typeof agentKey !== "string" ||
        (signingKey !== undefined && !validKey(signingKey))) return invalid()

    const [agents, grant, row] = await Promise.all([roster(ctx), readPayboxBudget(ctx.supabase, ctx), wallet(ctx)])
    if (!agents.some(a => a.key === agentKey)) return invalid()
    if (grant || !row?.walletAddress || row.rowId !== connectionId ||
        (row.oauth.expiresAt !== undefined && row.oauth.expiresAt <= Date.now())) return changed()
    if (validKey(row.signingKey) ? signingKey !== undefined : signingKey === undefined) return invalid()
    const credentials = await listPayboxCredentialsForToken(row.oauth.accessToken, undefined, "mainnet")
    const matches = credentials.filter(c => c.id === row.walletCredentialId)
    if (matches.length !== 1 || matches[0].address !== row.walletAddress ||
        matches[0].approvalMode !== "autonomous") return changed()
    if (signingKey && !await updateWorkspacePayboxBundle(adminClient(), ctx.workspaceId, row, {
      oauth: row.oauth, signingKey,
    })) return changed()

    await authorizePayboxBudget(ctx.supabase, {
      workspaceId: ctx.workspaceId, connectionId, agentKey, network: "mainnet", walletAddress: row.walletAddress,
      scopeHash: inferenceScope, perCallAtomic: CALL_UNITS, capAtomic: String(calls * Number(CALL_UNITS)),
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    })
    return reply({ ok: true })
  } catch { return unavailable() }
}

export async function DELETE(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return denied()
  try {
    const ctx = await payboxOwner()
    if (!ctx) return denied()
    await revokePayboxBudget(ctx.supabase, ctx)
    return reply({ ok: true })
  } catch { return unavailable() }
}
