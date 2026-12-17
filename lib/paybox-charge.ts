// Host only. The caller reserves an approved charge and owns submission and reconciliation.
// Never return signed bytes or SDK errors to a worker. There is no retry or broadcast here.
import type { SupabaseClient } from "@supabase/supabase-js"
import { randomUUID } from "node:crypto"
import { payboxApiBase, refreshOauth } from "./paybox-connect.ts"
import { listPayboxCredentialsForToken, loadWorkspacePayboxSecrets, updateWorkspacePayboxBundle } from "./paybox-workspace-server.ts"

const routes = {
  mainnet: { rpc: "https://api.mainnet-beta.solana.com", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  devnet: { rpc: "https://api.devnet.solana.com", mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" },
}

export type PayboxCharge = {
  workspaceId: string
  ownerId: string
  connectionId: string
  walletAddress: string
  network: keyof typeof routes
  recipient: string
  amountRaw: string
  expiresAt: number
}

type Host = { admin: SupabaseClient; fetchImpl?: typeof fetch; refresh?: typeof refreshOauth }

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("Charge rejected")
}

export async function signPayboxCharge(charge: PayboxCharge, host: Host) {
  try {
    const { workspaceId, ownerId, connectionId, walletAddress, network, recipient, amountRaw, expiresAt } = charge
    requireValid(typeof window === "undefined" && Number.isSafeInteger(expiresAt) && expiresAt > Date.now())
    requireValid(typeof amountRaw === "string" && /^[1-9]\d{0,14}$/.test(amountRaw))
    requireValid([workspaceId, ownerId, connectionId, walletAddress, recipient].every(x => typeof x === "string" && x.trim()))
    requireValid((network === "mainnet" || network === "devnet") && walletAddress !== recipient)
    const baseUrl = payboxApiBase()
    requireValid(new URL(baseUrl).origin === baseUrl && baseUrl.startsWith("https://"))

    async function load() {
      const row = await loadWorkspacePayboxSecrets(host.admin, { workspaceId })
      requireValid(row && row.rowId === connectionId && row.ownerId === ownerId &&
        row.network === network && row.walletAddress === walletAddress &&
        row.oauth.resource === baseUrl + "/mcp" && row.oauth.accessToken &&
        row.signingKey?.startsWith("pbxk1.") && row.walletCredentialId)
      return row
    }
    const current = await load()
    if (current.oauth.expiresAt !== undefined && current.oauth.expiresAt <= Date.now() + 30_000) {
      requireValid(current.oauth.refreshToken)
      const oauth = await (host.refresh ?? refreshOauth)(current.oauth)
      requireValid(oauth.accessToken && oauth.resource === current.oauth.resource && oauth.clientId === current.oauth.clientId)
      requireValid(await updateWorkspacePayboxBundle(host.admin, workspaceId, current, {
        oauth, signingKey: current.signingKey,
      }))
    }

    const [{ PublicKey, Transaction, TransactionInstruction }, spl, { PayboxClient }, { default: bs58 }] =
      await Promise.all([import("@solana/web3.js"), import("@solana/spl-token"), import("@paybox-sh/sdk"), import("bs58")])
    const payer = new PublicKey(walletAddress)
    const destination = new PublicKey(recipient)
    const mint = new PublicKey(routes[network].mint)
    const source = spl.getAssociatedTokenAddressSync(mint, payer)
    const target = spl.getAssociatedTokenAddressSync(mint, destination)
    const fetchImpl: typeof fetch = (url, init) => (host.fetchImpl ?? fetch)(url, {
      ...init, redirect: "error", signal: AbortSignal.timeout(10_000),
    })
    async function rpc(method: string, params: unknown[]) {
      const response = await fetchImpl(routes[network].rpc, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
      requireValid(response.ok)
      const { result, error } = await response.json()
      requireValid(!error)
      return result.value
    }
    const { blockhash } = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])
    requireValid(typeof blockhash === "string")
    // A random, non-identifying memo separates equal amounts within one block.
    // No account creation, priority fees, delegated signers or merchant instructions.
    const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
      spl.createTransferCheckedInstruction(source, mint, target, payer, BigInt(amountRaw), 6),
      new TransactionInstruction({ keys: [], programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), data: Buffer.from(randomUUID()) }),
    )
    const message = tx.serializeMessage()
    requireValid(tx.signatures.length === 1 && tx.signatures[0].publicKey.equals(payer))
    const fee = await rpc("getFeeForMessage", [message.toString("base64"), { commitment: "confirmed" }])
    requireValid(Number.isSafeInteger(fee) && fee >= 0 && fee <= 5000)
    const unsigned = tx.serialize({ requireAllSignatures: false })
    const active = await load()
    requireValid(active.walletCredentialId && active.walletCredentialId === current.walletCredentialId &&
      active.signingKey && active.signingKey === current.signingKey && Date.now() < expiresAt &&
      (active.oauth.expiresAt === undefined || active.oauth.expiresAt > Date.now()))
    const credentials = await listPayboxCredentialsForToken(active.oauth.accessToken, undefined, network, fetchImpl)
    const matches = credentials.filter(c => c.id === active.walletCredentialId)
    requireValid(matches.length === 1 && matches[0].address === walletAddress &&
      matches[0].approvalMode === "autonomous" && Date.now() < expiresAt)
    const client = new PayboxClient({
      baseUrl, token: active.oauth.accessToken, signingKey: active.signingKey, fetchImpl,
    })
    const response = await client.requestWalletSign({
      credentialId: active.walletCredentialId,
      chain: network === "mainnet" ? "solana:mainnet-beta" : "solana:devnet",
      contract: spl.TOKEN_PROGRAM_ID.toBase58(), fn: "transferChecked",
      valueCents: Math.ceil(Number(amountRaw) / 10_000),
      intent: { op: "solanaTransaction", address: walletAddress, transactionBase64: unsigned.toString("base64") },
    })
    const output = response.output
    requireValid(response.status === "success" && output?.output_type === "signature" &&
      output.credential_id === active.walletCredentialId)
    const value = output.value
    const encoded = typeof value === "string" ? value :
      value && typeof value === "object" && "signedTransactionBase64" in value ? value.signedTransactionBase64 : null
    requireValid(typeof encoded === "string" && encoded.length <= 1644)
    const bytes = Buffer.from(encoded, "base64")
    // Exactly one 64-byte signature slot. Compare wire bytes before deserializing.
    requireValid(bytes.toString("base64") === encoded && bytes[0] === 1 && bytes.subarray(65).equals(unsigned.subarray(65)))
    const signed = Transaction.from(bytes)
    requireValid(signed.signature && signed.verifySignatures())
    const final = await load()
    requireValid(final.updatedAt === active.updatedAt && final.signingKey === active.signingKey &&
      final.walletCredentialId === active.walletCredentialId && Date.now() < expiresAt)
    return { signedTransactionBase64: encoded, signature: bs58.encode(signed.signature) }
  } catch {
    throw new Error("PayBox charge signing unavailable")
  }
}
